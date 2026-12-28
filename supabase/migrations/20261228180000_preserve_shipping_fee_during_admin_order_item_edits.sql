DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef('public.set_order_items(uuid,jsonb,jsonb)'::regprocedure)
    INTO v_def;

  IF position('v_ord.shipping_method_id,' IN v_def) = 0
     OR position('shipping_total  = (v_priced ->> ''shipping_total'')::numeric,' IN v_def) = 0
     OR position('grand_total     = (v_priced ->> ''grand_total'')::numeric,' IN v_def) = 0
     OR position('''grand_total'', (v_priced ->> ''grand_total'')::numeric' IN v_def) = 0 THEN
    RAISE EXCEPTION 'set_order_items definition differs from the expected version; refusing to patch';
  END IF;

  v_def := replace(v_def,
    'v_ord.shipping_method_id,',
    'NULL::uuid,'
  );

  v_def := replace(v_def,
    'shipping_total  = (v_priced ->> ''shipping_total'')::numeric,',
    'shipping_total  = coalesce(v_ord.shipping_total, 0),'
  );

  v_def := replace(v_def,
    'grand_total     = (v_priced ->> ''grand_total'')::numeric,',
    'grand_total     = (v_priced ->> ''grand_total'')::numeric + coalesce(v_ord.shipping_total, 0),'
  );

  v_def := replace(v_def,
    '''grand_total'', (v_priced ->> ''grand_total'')::numeric',
    '''grand_total'', (v_priced ->> ''grand_total'')::numeric + coalesce(v_ord.shipping_total, 0)'
  );

  v_def := replace(v_def,
    '''Order items updated by staff (new total: ৳'' || (v_priced ->> ''grand_total'') || '')''',
    '''Order items updated by staff (new total: ৳'' || ((v_priced ->> ''grand_total'')::numeric + coalesce(v_ord.shipping_total, 0))::text || '')'''
  );

  EXECUTE v_def;
END
$migration$;