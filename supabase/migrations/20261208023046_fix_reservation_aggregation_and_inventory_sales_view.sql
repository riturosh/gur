-- Fix duplicate-line aggregation in idempotent reservations and expose shipped sales totals.
CREATE OR REPLACE FUNCTION private.reserve_order_stock(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE v_wh uuid; v_item record; v_comp record; v_status public.order_status;
BEGIN
  SELECT status INTO v_status FROM public.orders WHERE id=p_order_id;
  IF v_status IS DISTINCT FROM 'confirmed'::public.order_status THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.order_stock_reservations WHERE order_id=p_order_id) THEN RETURN; END IF;
  SELECT id INTO v_wh FROM public.warehouses WHERE is_default AND is_active ORDER BY created_at LIMIT 1;
  IF v_wh IS NULL THEN SELECT id INTO v_wh FROM public.warehouses WHERE is_active ORDER BY created_at LIMIT 1; END IF;
  IF v_wh IS NULL THEN RETURN; END IF;
  FOR v_item IN SELECT variant_id,quantity,is_combo,combo_components FROM public.order_items WHERE order_id=p_order_id LOOP
    IF coalesce(v_item.is_combo,false) AND jsonb_typeof(v_item.combo_components)='array' AND jsonb_array_length(v_item.combo_components)>0 THEN
      FOR v_comp IN SELECT (c->>'component_variant_id')::uuid comp_var_id,(c->>'quantity')::numeric comp_qty FROM jsonb_array_elements(v_item.combo_components) c LOOP
        IF v_comp.comp_var_id IS NOT NULL AND v_comp.comp_qty>0 THEN
          INSERT INTO public.order_stock_reservations(order_id,variant_id,warehouse_id,quantity) VALUES(p_order_id,v_comp.comp_var_id,v_wh,v_item.quantity*v_comp.comp_qty)
          ON CONFLICT(order_id,variant_id,warehouse_id) DO UPDATE SET quantity=public.order_stock_reservations.quantity+EXCLUDED.quantity;
          INSERT INTO public.inventory_levels(variant_id,warehouse_id,reserved) VALUES(v_comp.comp_var_id,v_wh,v_item.quantity*v_comp.comp_qty)
          ON CONFLICT(variant_id,warehouse_id) DO UPDATE SET reserved=public.inventory_levels.reserved+EXCLUDED.reserved,updated_at=now();
        END IF;
      END LOOP;
    ELSIF v_item.variant_id IS NOT NULL THEN
      INSERT INTO public.order_stock_reservations(order_id,variant_id,warehouse_id,quantity) VALUES(p_order_id,v_item.variant_id,v_wh,v_item.quantity)
      ON CONFLICT(order_id,variant_id,warehouse_id) DO UPDATE SET quantity=public.order_stock_reservations.quantity+EXCLUDED.quantity;
      INSERT INTO public.inventory_levels(variant_id,warehouse_id,reserved) VALUES(v_item.variant_id,v_wh,v_item.quantity)
      ON CONFLICT(variant_id,warehouse_id) DO UPDATE SET reserved=public.inventory_levels.reserved+EXCLUDED.reserved,updated_at=now();
    END IF;
  END LOOP;
END; $function$;

CREATE OR REPLACE VIEW public.admin_inventory_sales WITH (security_invoker=true) AS
SELECT variant_id,warehouse_id,sum(-quantity_delta)::numeric AS total_sales
FROM public.stock_movements
WHERE movement_type='sale'::public.stock_movement_type
GROUP BY variant_id,warehouse_id;