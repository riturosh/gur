-- Restore the inventory rules: confirmed, processing and shipped orders remain
-- reserved until delivery. Reconcile On Hand from the immutable stock movement
-- ledger; the current 100 kg values are not supported by receipts/sales history.
DO $migration$
DECLARE
  v_def text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.set_order_items(uuid,jsonb,jsonb)'::regprocedure)
    INTO v_def;

  v_new := replace(
    v_def,
    'IF v_had_reservations AND v_ord.status = ''confirmed'' THEN',
    'IF v_had_reservations AND v_ord.status IN (''confirmed'', ''processing'', ''shipped'') THEN'
  );
  v_new := replace(
    v_new,
    'ELSIF v_ord.status = ''confirmed'' THEN',
    'ELSIF v_ord.status IN (''confirmed'', ''processing'', ''shipped'') THEN'
  );

  IF v_new = v_def THEN
    RAISE EXCEPTION 'Could not locate reservation status checks; refusing to patch';
  END IF;

  EXECUTE v_new;
END
$migration$;

-- Rebuild the reservation ledger from every undelivered order.
DELETE FROM public.order_stock_reservations;

WITH default_warehouse AS (
  SELECT id FROM public.warehouses
  WHERE is_default AND is_active
  ORDER BY created_at
  LIMIT 1
),
reservation_lines AS (
  SELECT
    oi.order_id,
    oi.variant_id,
    coalesce(oi.warehouse_id, (SELECT id FROM default_warehouse)) AS warehouse_id,
    oi.quantity AS quantity
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  WHERE o.status IN ('confirmed', 'processing', 'shipped')
    AND coalesce(oi.is_combo, false) = false
    AND oi.variant_id IS NOT NULL

  UNION ALL

  SELECT
    oi.order_id,
    (component.value ->> 'component_variant_id')::uuid AS variant_id,
    coalesce(oi.warehouse_id, (SELECT id FROM default_warehouse)) AS warehouse_id,
    oi.quantity * (component.value ->> 'quantity')::numeric AS quantity
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(oi.combo_components) = 'array' THEN oi.combo_components
      ELSE '[]'::jsonb
    END
  ) AS component(value)
  WHERE o.status IN ('confirmed', 'processing', 'shipped')
    AND coalesce(oi.is_combo, false) = true
)
INSERT INTO public.order_stock_reservations(order_id, variant_id, warehouse_id, quantity)
SELECT order_id, variant_id, warehouse_id, sum(quantity)
FROM reservation_lines
WHERE variant_id IS NOT NULL AND warehouse_id IS NOT NULL AND quantity > 0
GROUP BY order_id, variant_id, warehouse_id;

-- The movement ledger is the source of truth for physical stock:
-- receipts + adjustments - delivered sales.
WITH ledger AS (
  SELECT
    il.variant_id,
    il.warehouse_id,
    greatest(coalesce(sum(sm.quantity_delta), 0), 0) AS on_hand
  FROM public.inventory_levels il
  LEFT JOIN public.stock_movements sm
    ON sm.variant_id = il.variant_id
   AND sm.warehouse_id = il.warehouse_id
  GROUP BY il.variant_id, il.warehouse_id
),
reserved_totals AS (
  SELECT variant_id, warehouse_id, sum(quantity) AS reserved
  FROM public.order_stock_reservations
  GROUP BY variant_id, warehouse_id
)
UPDATE public.inventory_levels il
SET on_hand = ledger.on_hand,
    reserved = coalesce(reserved_totals.reserved, 0),
    updated_at = now()
FROM ledger
LEFT JOIN reserved_totals
  ON reserved_totals.variant_id = ledger.variant_id
 AND reserved_totals.warehouse_id = ledger.warehouse_id
WHERE il.variant_id = ledger.variant_id
  AND il.warehouse_id = ledger.warehouse_id;
