-- Keep order item edits and reservation ledger in sync before processing starts.
-- Confirmed orders release their prior ledger reservations and rebuild them from the
-- updated order_items. Pending/draft orders remain unreserved until confirmation.
-- Processing and later statuses cannot have their order lines edited.
DO $migration$
DECLARE v_def text; v_new text;
BEGIN
 SELECT pg_get_functiondef('public.set_order_items(uuid,jsonb,jsonb)'::regprocedure) INTO v_def;
 v_new:=regexp_replace(v_def,'(?s)  -- 1\. Release previous stock reservations for all items in this order.*?  -- 2\. Clear old items',
 E'  -- 1. Release authoritative reservation ledger for confirmed orders.\n  IF v_ord.status = ''confirmed'' THEN\n    PERFORM private.release_order_stock(p_order_id);\n  END IF;\n\n  -- 2. Clear old items');
 IF v_new=v_def THEN RAISE EXCEPTION 'Could not patch reservation release block'; END IF;
 v_def:=v_new;
 v_new:=regexp_replace(v_def,'(?s)  -- 4\. Re-reserve stock for each item in default warehouse.*?  -- 5\. Insert new order items',
 '  -- 4. Re-reserve from updated order lines after insert.');
 IF v_new=v_def THEN RAISE EXCEPTION 'Could not patch manual reserve block'; END IF;
 v_def:=v_new;
 v_new:=regexp_replace(v_def,'(  -- Refuse if already has shipments or paid)',
 E'  -- Lock order line edits when processing starts.\n  IF v_ord.status = ''processing'' THEN\n    RAISE EXCEPTION ''ORDER_PROCESSING_LOCKED: order items cannot be edited after processing starts'' USING errcode = ''P0001'';\n  END IF;\n\n\\1');
 IF v_new=v_def THEN RAISE EXCEPTION 'Could not add processing guard'; END IF;
 v_def:=v_new;
 v_new:=regexp_replace(v_def,'(  -- 6\. Update order totals)',
 E'  -- Recreate the reservation ledger and aggregate only after the new lines exist.\n  IF v_ord.status = ''confirmed'' THEN\n    PERFORM private.reserve_order_stock(p_order_id);\n  END IF;\n\n\\1');
 IF v_new=v_def THEN RAISE EXCEPTION 'Could not add reservation recreation'; END IF;
 v_def:=v_new;
 IF position('PERFORM private.release_order_stock(p_order_id);' in v_def)=0
 OR position('PERFORM private.reserve_order_stock(p_order_id);' in v_def)=0
 OR position('ORDER_PROCESSING_LOCKED' in v_def)=0 THEN RAISE EXCEPTION 'Patch validation failed'; END IF;
 EXECUTE v_def;
END $migration$;
