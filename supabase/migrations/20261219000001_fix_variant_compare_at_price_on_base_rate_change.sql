-- Keep compare_at_price valid when the product's base price per kg changes.
-- The previous trigger updated only price, which could make compare_at_price
-- equal to (or lower than) price and violate product_variants_check.

CREATE OR REPLACE FUNCTION public.sync_product_variant_prices()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  calculated_price numeric;
BEGIN
  IF NEW.price_per_kg IS DISTINCT FROM OLD.price_per_kg
     AND NEW.price_per_kg IS NOT NULL THEN
    UPDATE public.product_variants AS pv
       SET price = round(
             coalesce(
               nullif(pv.weight_grams, 0) / 1000.0,
               pv.net_quantity,
               1.0
             ) * NEW.price_per_kg,
             2
           ),
           compare_at_price = CASE
             WHEN pv.compare_at_price > round(
               coalesce(
                 nullif(pv.weight_grams, 0) / 1000.0,
                 pv.net_quantity,
                 1.0
               ) * NEW.price_per_kg,
               2
             )
             THEN pv.compare_at_price
             ELSE NULL
           END,
           updated_at = now()
     WHERE pv.product_id = NEW.id
       AND coalesce(pv.is_combo, false) = false;
  END IF;

  RETURN NEW;
END;
$function$;
