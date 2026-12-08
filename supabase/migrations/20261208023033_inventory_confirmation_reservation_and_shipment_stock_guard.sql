-- Reserve stock only on confirmation and enforce physical stock at shipment time.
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

CREATE OR REPLACE FUNCTION private.orders_after_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  IF new.status IS DISTINCT FROM old.status THEN
    INSERT INTO public.order_events(order_id,event_type,from_value,to_value,actor_id)
    VALUES(new.id,'status_changed',old.status::text,new.status::text,auth.uid());
  END IF;
  IF new.status='confirmed' AND old.status IS DISTINCT FROM 'confirmed' THEN
    PERFORM private.reserve_order_stock(new.id);
  END IF;
  IF new.status='cancelled' AND old.status<>'cancelled' THEN
    PERFORM private.release_order_stock(new.id);
    UPDATE public.payments SET status='cancelled' WHERE order_id=new.id AND kind='charge' AND status IN ('initiated','pending');
    WITH gone AS (DELETE FROM public.coupon_redemptions WHERE order_id=new.id RETURNING coupon_id)
    UPDATE public.coupons c SET used_count=greatest(c.used_count-1,0) FROM gone WHERE c.id=gone.coupon_id;
  END IF;
  RETURN null;
END; $function$;

CREATE OR REPLACE FUNCTION private.guard_shipment_item_stock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_ship public.shipments; v_item public.order_items; v_track boolean; v_wh uuid;
  v_component record; v_on_hand numeric; v_required numeric;
BEGIN
  SELECT * INTO v_ship FROM public.shipments WHERE id=new.shipment_id;
  SELECT * INTO v_item FROM public.order_items WHERE id=new.order_item_id FOR UPDATE;
  IF v_item.id IS NULL OR v_ship.id IS NULL THEN RAISE EXCEPTION 'SHIPMENT_ITEM_REFERENCE_INVALID' USING errcode='P0001'; END IF;
  v_wh:=coalesce(v_ship.warehouse_id,v_item.warehouse_id);
  IF v_wh IS NULL THEN RAISE EXCEPTION 'NO_WAREHOUSE: set a warehouse on the shipment' USING errcode='P0001'; END IF;
  IF new.quantity<=0 THEN RAISE EXCEPTION 'INVALID_SHIPMENT_QUANTITY' USING errcode='P0001'; END IF;

  IF coalesce(v_item.is_combo,false) AND jsonb_typeof(v_item.combo_components)='array' AND jsonb_array_length(v_item.combo_components)>0 THEN
    FOR v_component IN SELECT (c->>'component_variant_id')::uuid variant_id,(c->>'quantity')::numeric component_qty FROM jsonb_array_elements(v_item.combo_components) c LOOP
      IF v_component.variant_id IS NOT NULL AND v_component.component_qty>0 THEN
        v_required:=new.quantity*v_component.component_qty; v_on_hand:=0;
        SELECT on_hand INTO v_on_hand FROM public.inventory_levels WHERE variant_id=v_component.variant_id AND warehouse_id=v_wh FOR UPDATE;
        v_on_hand:=coalesce(v_on_hand,0);
        IF v_on_hand<v_required THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK: variant % requires %, but only % is on hand in warehouse %',v_component.variant_id,v_required,v_on_hand,v_wh USING errcode='P0001'; END IF;
      END IF;
    END LOOP;
  ELSE
    SELECT track_inventory INTO v_track FROM public.product_variants WHERE id=v_item.variant_id;
    IF coalesce(v_track,false) THEN
      v_on_hand:=0;
      SELECT on_hand INTO v_on_hand FROM public.inventory_levels WHERE variant_id=v_item.variant_id AND warehouse_id=v_wh FOR UPDATE;
      v_on_hand:=coalesce(v_on_hand,0);
      IF v_on_hand<new.quantity THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK: variant % requires %, but only % is on hand in warehouse %',v_item.variant_id,new.quantity,v_on_hand,v_wh USING errcode='P0001'; END IF;
    END IF;
  END IF;
  RETURN new;
END; $function$;

DROP TRIGGER IF EXISTS trg_guard_shipment_item_stock ON public.shipment_items;
CREATE TRIGGER trg_guard_shipment_item_stock BEFORE INSERT ON public.shipment_items
FOR EACH ROW EXECUTE FUNCTION private.guard_shipment_item_stock();