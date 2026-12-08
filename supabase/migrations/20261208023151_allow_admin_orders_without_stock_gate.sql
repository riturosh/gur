-- Remove stock-availability gating from staff order placement. Stock is enforced only at shipment.
DO $migration$
DECLARE
  v_signature regprocedure := 'public.place_admin_order(jsonb,jsonb,jsonb,uuid,public.payment_method,text,text,uuid,jsonb,jsonb,text,uuid,uuid,jsonb,numeric)'::regprocedure;
  v_definition text;
  v_start integer;
  v_end integer;
BEGIN
  SELECT pg_get_functiondef(v_signature) INTO v_definition;
  v_start := strpos(v_definition, '  -- reserve stock atomically');
  v_end := strpos(v_definition, '  -- the order');
  IF v_start=0 OR v_end=0 OR v_end<=v_start THEN
    RAISE EXCEPTION 'Could not locate the legacy stock gate in place_admin_order; aborting safely';
  END IF;
  v_definition := substr(v_definition,1,v_start-1)
    || E'  -- Inventory is informational at order placement. Reservation happens only on confirmation.\n'
    || E'  select w.id into v_wh from public.warehouses w where w.is_default and w.is_active;\n'
    || E'  if v_wh is null then\n'
    || E'    raise exception ''NO_DEFAULT_WAREHOUSE: configure an active default warehouse'' using errcode = ''P0001'';\n'
    || E'  end if;\n\n'
    || substr(v_definition,v_end);
  EXECUTE v_definition;
END
$migration$;