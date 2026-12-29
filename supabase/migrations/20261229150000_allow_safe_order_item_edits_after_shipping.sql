-- Allow staff to correct order lines after processing, shipment, payment, or delivery.
-- Shipment and stock-movement ledgers remain immutable; delivered stock is corrected
-- only with compensating adjustment movements.
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_check;

COMMENT ON CONSTRAINT order_items_shipped_quantity_check ON public.order_items IS
  'Historical shipped quantity remains non-negative and may exceed the currently edited order quantity.';

CREATE OR REPLACE FUNCTION public.set_order_items(
  p_order_id uuid,
  p_items jsonb,
  p_price_overrides jsonb DEFAULT NULL::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff boolean := coalesce(private.can_manage_orders(), false);
  v_ord public.orders;
  v_priced jsonb;
  v_wh uuid;
  v_res_wh uuid;
  v_had_reservations boolean := false;
  v_new_item record;
  v_existing_id uuid;
  v_used_ids uuid[] := ARRAY[]::uuid[];
  v_old_item record;
  v_res_item record;
  v_component record;
  v_stock record;
  v_current_effect numeric;
  v_desired_qty numeric;
  v_delta numeric;
  v_track boolean;
  v_warehouse uuid;
  v_district smallint;
  v_total numeric;
BEGIN
  IF NOT v_staff THEN
    RAISE EXCEPTION 'FORBIDDEN: staff access required' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_ord
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND' USING errcode = 'P0001';
  END IF;

  IF v_ord.status IN ('cancelled', 'returned') THEN
    RAISE EXCEPTION 'ORDER_FINAL: cancelled or returned orders cannot have their items edited'
      USING errcode = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.order_stock_reservations WHERE order_id = p_order_id
  ) INTO v_had_reservations;

  IF v_had_reservations THEN
    SELECT warehouse_id INTO v_res_wh
      FROM public.order_stock_reservations
     WHERE order_id = p_order_id
     GROUP BY warehouse_id
     ORDER BY sum(quantity) DESC
     LIMIT 1;
    PERFORM private.release_order_stock(p_order_id);
  END IF;

  SELECT id INTO v_wh
    FROM public.warehouses
   WHERE is_default AND is_active
   ORDER BY created_at
   LIMIT 1;
  IF v_wh IS NULL THEN
    SELECT id INTO v_wh FROM public.warehouses
     WHERE is_active ORDER BY created_at LIMIT 1;
  END IF;
  v_wh := coalesce(v_res_wh, v_wh);

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    v_priced := jsonb_build_object(
      'items', '[]'::jsonb,
      'subtotal', 0,
      'discount_total', 0,
      'tax_total', 0,
      'grand_total', 0,
      'total_weight_kg', 0
    );
  ELSE
    v_district := nullif(v_ord.shipping_address ->> 'district_id', '')::smallint;
    v_priced := private.price_cart(
      p_items,
      v_district,
      NULL::uuid,
      v_ord.coupon_code,
      v_ord.user_id,
      v_ord.business_id,
      v_ord.customer_phone,
      p_price_overrides
    );
  END IF;

  -- Update existing rows in place to preserve order_item IDs used by shipment history.
  FOR v_new_item IN
    SELECT *
      FROM jsonb_to_recordset(coalesce(v_priced -> 'items', '[]'::jsonb)) AS x(
        variant_id uuid,
        product_id uuid,
        sku text,
        product_name text,
        variant_name text,
        net_quantity numeric,
        net_unit text,
        quantity numeric,
        unit_price numeric,
        tax_rate numeric,
        tax_amount numeric,
        weight_grams integer
      )
  LOOP
    SELECT oi.id INTO v_existing_id
      FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND oi.variant_id IS NOT DISTINCT FROM v_new_item.variant_id
       AND NOT (oi.id = ANY(v_used_ids))
     ORDER BY oi.created_at, oi.id
     LIMIT 1
     FOR UPDATE;

    IF v_existing_id IS NOT NULL THEN
      UPDATE public.order_items
         SET product_id = v_new_item.product_id,
             warehouse_id = coalesce(warehouse_id, v_wh),
             sku = v_new_item.sku,
             product_name = v_new_item.product_name,
             variant_name = v_new_item.variant_name,
             net_quantity = v_new_item.net_quantity,
             net_unit = nullif(v_new_item.net_unit, '')::public.uom,
             quantity = v_new_item.quantity,
             unit_price = v_new_item.unit_price,
             tax_rate = coalesce(v_new_item.tax_rate, 0),
             tax_amount = coalesce(v_new_item.tax_amount, 0),
             weight_grams = coalesce(v_new_item.weight_grams, 0)
       WHERE id = v_existing_id;
    ELSE
      INSERT INTO public.order_items (
        order_id, variant_id, product_id, warehouse_id, sku, product_name, variant_name,
        net_quantity, net_unit, quantity, unit_price, tax_rate, tax_amount, weight_grams
      ) VALUES (
        p_order_id, v_new_item.variant_id, v_new_item.product_id, v_wh,
        v_new_item.sku, v_new_item.product_name, v_new_item.variant_name,
        v_new_item.net_quantity, nullif(v_new_item.net_unit, '')::public.uom,
        v_new_item.quantity, v_new_item.unit_price,
        coalesce(v_new_item.tax_rate, 0), coalesce(v_new_item.tax_amount, 0),
        coalesce(v_new_item.weight_grams, 0)
      )
      RETURNING id INTO v_existing_id;
    END IF;

    v_used_ids := array_append(v_used_ids, v_existing_id);
    v_existing_id := NULL;
  END LOOP;

  -- A line referenced by an immutable shipment cannot be deleted. Keep its history intact.
  FOR v_old_item IN
    SELECT oi.id, oi.variant_id
      FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND NOT (oi.id = ANY(v_used_ids))
     FOR UPDATE
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.shipment_items si WHERE si.order_item_id = v_old_item.id
    ) THEN
      RAISE EXCEPTION
        'ORDER_ITEM_HAS_SHIPMENT_HISTORY: a product already recorded in a shipment cannot be removed; change its quantity instead'
        USING errcode = 'P0001';
    END IF;

    DELETE FROM public.order_items WHERE id = v_old_item.id;
  END LOOP;

  -- Rebuild reservations only when this order already had a reservation ledger.
  -- This preserves confirmed/processing/shipped reservations without changing their warehouse.
  IF v_had_reservations THEN
    IF v_wh IS NULL THEN
      RAISE EXCEPTION 'NO_WAREHOUSE: cannot rebuild this order reservation' USING errcode = 'P0001';
    END IF;

    FOR v_res_item IN
      SELECT oi.variant_id, oi.quantity, oi.is_combo, oi.combo_components
        FROM public.order_items oi
       WHERE oi.order_id = p_order_id
    LOOP
      IF coalesce(v_res_item.is_combo, false)
         AND jsonb_typeof(v_res_item.combo_components) = 'array'
         AND jsonb_array_length(v_res_item.combo_components) > 0 THEN
        FOR v_component IN
          SELECT (c ->> 'component_variant_id')::uuid AS variant_id,
                 (c ->> 'quantity')::numeric AS component_qty
            FROM jsonb_array_elements(v_res_item.combo_components) c
        LOOP
          IF v_component.variant_id IS NOT NULL AND v_component.component_qty > 0 THEN
            INSERT INTO public.order_stock_reservations(order_id, variant_id, warehouse_id, quantity)
            VALUES (p_order_id, v_component.variant_id, v_wh, v_res_item.quantity * v_component.component_qty)
            ON CONFLICT (order_id, variant_id, warehouse_id)
            DO UPDATE SET quantity = EXCLUDED.quantity;

            INSERT INTO public.inventory_levels(variant_id, warehouse_id, reserved)
            VALUES (v_component.variant_id, v_wh, v_res_item.quantity * v_component.component_qty)
            ON CONFLICT (variant_id, warehouse_id)
            DO UPDATE SET reserved = public.inventory_levels.reserved + EXCLUDED.reserved,
                          updated_at = now();
          END IF;
        END LOOP;
      ELSIF v_res_item.variant_id IS NOT NULL THEN
        INSERT INTO public.order_stock_reservations(order_id, variant_id, warehouse_id, quantity)
        VALUES (p_order_id, v_res_item.variant_id, v_wh, v_res_item.quantity)
        ON CONFLICT (order_id, variant_id, warehouse_id)
        DO UPDATE SET quantity = EXCLUDED.quantity;

        INSERT INTO public.inventory_levels(variant_id, warehouse_id, reserved)
        VALUES (v_res_item.variant_id, v_wh, v_res_item.quantity)
        ON CONFLICT (variant_id, warehouse_id)
        DO UPDATE SET reserved = public.inventory_levels.reserved + EXCLUDED.reserved,
                      updated_at = now();
      END IF;
    END LOOP;
  ELSIF v_ord.status = 'confirmed' THEN
    PERFORM private.reserve_order_stock(p_order_id);
  END IF;

  -- Delivered orders already have immutable sale movements. Reconcile the net
  -- per-order stock effect with compensating adjustments; never edit/delete history.
  IF v_ord.status = 'delivered' THEN
    IF EXISTS (
      SELECT 1 FROM public.order_items oi
      JOIN public.product_variants pv ON pv.id = oi.variant_id
      WHERE oi.order_id = p_order_id AND (coalesce(oi.is_combo, false) OR pv.is_combo)
    ) THEN
      RAISE EXCEPTION 'COMBO_ORDER_EDIT_REQUIRES_COMPONENT_RECONCILIATION'
        USING errcode = 'P0001';
    END IF;

    FOR v_stock IN
      SELECT variant_id
        FROM public.stock_movements
       WHERE order_id = p_order_id
         AND (movement_type = 'sale'
              OR (movement_type = 'adjustment' AND note LIKE 'Admin order item edit reconciliation:%'))
      UNION
      SELECT oi.variant_id
        FROM public.order_items oi
       WHERE oi.order_id = p_order_id AND oi.variant_id IS NOT NULL
    LOOP
      SELECT coalesce(sum(sm.quantity_delta), 0)
        INTO v_current_effect
        FROM public.stock_movements sm
       WHERE sm.order_id = p_order_id
         AND sm.variant_id = v_stock.variant_id
         AND (sm.movement_type = 'sale'
              OR (sm.movement_type = 'adjustment' AND sm.note LIKE 'Admin order item edit reconciliation:%'));

      SELECT coalesce(sum(oi.quantity), 0)
        INTO v_desired_qty
        FROM public.order_items oi
       WHERE oi.order_id = p_order_id AND oi.variant_id = v_stock.variant_id;

      SELECT coalesce(pv.track_inventory, false)
        INTO v_track
        FROM public.product_variants pv
       WHERE pv.id = v_stock.variant_id;

      IF coalesce(v_track, false) THEN
        v_delta := (-v_desired_qty) - coalesce(v_current_effect, 0);
      ELSE
        v_delta := 0;
      END IF;

      IF abs(coalesce(v_delta, 0)) > 0.000001 THEN
        SELECT sm.warehouse_id INTO v_warehouse
          FROM public.stock_movements sm
         WHERE sm.order_id = p_order_id
           AND sm.variant_id = v_stock.variant_id
           AND sm.movement_type = 'sale'
         ORDER BY sm.created_at, sm.id
         LIMIT 1;

        IF v_warehouse IS NULL THEN
          SELECT oi.warehouse_id INTO v_warehouse
            FROM public.order_items oi
           WHERE oi.order_id = p_order_id AND oi.variant_id = v_stock.variant_id
           LIMIT 1;
        END IF;
        v_warehouse := coalesce(v_warehouse, v_wh);

        IF v_warehouse IS NULL THEN
          RAISE EXCEPTION 'NO_WAREHOUSE: cannot reconcile delivered order stock'
            USING errcode = 'P0001';
        END IF;

        INSERT INTO public.stock_movements(
          variant_id, warehouse_id, movement_type, quantity_delta, order_id, note, created_by
        ) VALUES (
          v_stock.variant_id,
          v_warehouse,
          'adjustment',
          v_delta,
          p_order_id,
          'Admin order item edit reconciliation: delivered order line correction',
          auth.uid()
        );
      END IF;
    END LOOP;
  END IF;

  UPDATE public.orders
     SET subtotal = coalesce((v_priced ->> 'subtotal')::numeric, 0),
         discount_total = coalesce((v_priced ->> 'discount_total')::numeric, 0),
         shipping_total = coalesce(v_ord.shipping_total, 0),
         tax_total = coalesce((v_priced ->> 'tax_total')::numeric, 0),
         grand_total = coalesce((v_priced ->> 'grand_total')::numeric, 0) + coalesce(v_ord.shipping_total, 0),
         total_weight_kg = coalesce((v_priced ->> 'total_weight_kg')::numeric, 0),
         updated_at = now()
   WHERE id = p_order_id;

  v_total := coalesce((v_priced ->> 'grand_total')::numeric, 0) + coalesce(v_ord.shipping_total, 0);

  INSERT INTO public.order_events(order_id, event_type, to_value, message, actor_id)
  VALUES (
    p_order_id,
    'note_added',
    v_ord.status::text,
    'Order items updated by staff (new total: ৳' || v_total::text || ')',
    auth.uid()
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'grand_total', v_total,
    'items', coalesce(v_priced -> 'items', '[]'::jsonb)
  );
END;
$function$;
