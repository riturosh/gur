DO $migration$
DECLARE
  v_def text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.set_order_items(uuid,jsonb,jsonb)'::regprocedure)
    INTO v_def;

  IF position('DO UPDATE SET quantity = EXCLUDED.quantity;' IN v_def) = 0 THEN
    RAISE EXCEPTION 'Expected reservation upsert clauses were not found; refusing to patch';
  END IF;

  v_new := replace(
    v_def,
    'DO UPDATE SET quantity = EXCLUDED.quantity;',
    'DO UPDATE SET quantity = public.order_stock_reservations.quantity + EXCLUDED.quantity;'
  );

  IF v_new = v_def THEN
    RAISE EXCEPTION 'Reservation aggregation patch made no changes';
  END IF;

  EXECUTE v_new;
END
$migration$;
