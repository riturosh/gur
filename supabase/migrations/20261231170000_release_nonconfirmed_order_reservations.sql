-- Reservations are only for confirmed orders. Shipped orders must not reduce
-- Available stock; their stock is deducted only when delivery is recorded.
DO $migration$
DECLARE
  v_def text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.set_order_items(uuid,jsonb,jsonb)'::regprocedure)
    INTO v_def;

  v_new := replace(
    v_def,
    '-- Rebuild reservations only when this order already had a reservation ledger.
  -- This preserves confirmed/processing/shipped reservations without changing their warehouse.
  IF v_had_reservations THEN',
    '-- Rebuild reservations only for confirmed orders. Processing/shipped/delivered
  -- orders release reservations; stock is deducted only on delivery.
  IF v_had_reservations AND v_ord.status = ''confirmed'' THEN'
  );

  IF v_new = v_def THEN
    RAISE EXCEPTION 'Could not locate reservation rebuild block; refusing to patch';
  END IF;

  EXECUTE v_new;
END
$migration$;

-- Remove stale reservations left on shipped/processing/delivered orders and
-- reconcile the inventory_levels aggregate from the actual reservation ledger.
WITH stale AS (
  DELETE FROM public.order_stock_reservations r
  USING public.orders o
  WHERE o.id = r.order_id
    AND o.status <> 'confirmed'
  RETURNING r.variant_id, r.warehouse_id, r.quantity
),
released AS (
  SELECT variant_id, warehouse_id, sum(quantity) AS qty
  FROM stale
  WHERE variant_id IS NOT NULL AND warehouse_id IS NOT NULL
  GROUP BY variant_id, warehouse_id
)
UPDATE public.inventory_levels il
   SET reserved = greatest(il.reserved - released.qty, 0),
       updated_at = now()
  FROM released
 WHERE il.variant_id = released.variant_id
   AND il.warehouse_id = released.warehouse_id;
