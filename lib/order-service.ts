import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { normalizeBdPhone } from "@/lib/phone";
import { formatDateTime } from "@/lib/utils";
import { isValidUuid } from "@/lib/security";
import { parseDatabaseError, DatabaseOperationError } from "@/lib/supabase/error-handler";
import { triggerCapiPurchaseInternal } from "@/lib/capi-service";
import { mergeOrderAttribution } from "@/lib/order-attribution";
import type { Order, OrderNote, OrderNoteType } from "@/types/order";

export function parseDbNoteToDomainInternal(
  n: any,
  defaultOrderNumber: string
): OrderNote {
  const rawText = (n.note || n.text || "").trim();
  let parsedType: OrderNoteType = "internal";
  let parsedText = rawText;

  if (n.type === "customer") {
    parsedType = "customer";
  } else if (n.type === "delivery" || n.type === "delivery_note") {
    parsedType = "delivery";
  } else if (n.type === "packaging" || n.type === "packaging_note") {
    parsedType = "packaging";
  } else if (n.type === "system" || n.type === "system_note") {
    parsedType = "system";
  } else {
    parsedType = "internal";
  }

  if (rawText.startsWith("[Delivery Note] ")) {
    parsedText = rawText.replace("[Delivery Note] ", "").trim();
  } else if (rawText.startsWith("[Packaging Note] ")) {
    parsedText = rawText.replace("[Packaging Note] ", "").trim();
  } else if (rawText.startsWith("[Internal Note] ")) {
    parsedText = rawText.replace("[Internal Note] ", "").trim();
  } else if (rawText.startsWith("[System Note] ")) {
    parsedText = rawText.replace("[System Note] ", "").trim();
  }

  return {
    id: String(n.id),
    order_id: String(n.order_id || ""),
    order_number: String(n.order_number || defaultOrderNumber || ""),
    author: n.author || "Admin Staff",
    text: parsedText,
    type: parsedType,
    created_at: formatDateTime(n.created_at || new Date().toISOString()),
  };
}

export async function persistOrderUpdateInternal(
  updatedOrder: Order,
  syncItems: boolean = true,
  authorName: string = "Admin Staff"
): Promise<Order> {
  const client = getSupabaseAdmin();
  const orderId = updatedOrder.id;

  const dbStatus =
    updatedOrder.status === "partially_delivered"
      ? "delivered"
      : updatedOrder.status;

  const calculatedSubtotal = (updatedOrder.items || []).reduce(
    (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unit_price) || 0),
    0
  );
  const subtotal =
    updatedOrder.subtotal !== undefined ? Number(updatedOrder.subtotal) : calculatedSubtotal;
  const shippingTotal = Number(updatedOrder.shipping_total) || 0;
  const discountTotal = Number(updatedOrder.discount_total) || 0;
  const grandTotal =
    updatedOrder.grand_total !== undefined
      ? Number(updatedOrder.grand_total)
      : Math.max(0, subtotal - discountTotal + shippingTotal);

  const seenSaveKeys = new Set<string>();
  const deduplicatedNotes = (updatedOrder.notes || []).filter((n) => {
    const key = `${n.type || "internal"}:${(n.text || "").trim()}`;
    if (!n.text?.trim() || seenSaveKeys.has(key)) return false;
    seenSaveKeys.add(key);
    return true;
  });
  const resultOrder: Order = {
    ...updatedOrder,
    notes: deduplicatedNotes,
  };

  const normalizedPhone = updatedOrder.phone ? normalizeBdPhone(updatedOrder.phone) : null;
  const normalizedAltPhone = updatedOrder.alternative_phone
    ? normalizeBdPhone(updatedOrder.alternative_phone)
    : null;
  const rawShippingPhone =
    updatedOrder.address?.phone || updatedOrder.shipping_phone || updatedOrder.phone;
  const normalizedShippingPhone = rawShippingPhone
    ? normalizeBdPhone(rawShippingPhone)
    : normalizedPhone;

  const updatePayload: Record<string, any> = {
    customer_name: updatedOrder.customer ? updatedOrder.customer.trim() : null,
    customer_phone: normalizedPhone,
    customer_alternative_phone: normalizedAltPhone,
    shipping_phone: normalizedShippingPhone,
    customer_email: updatedOrder.email ? updatedOrder.email.trim() : null,
    status: dbStatus,
    payment_status: updatedOrder.payment,
    payment_method: updatedOrder.method || "cod",
    channel: updatedOrder.channel || "web",
    fulfillment_status: updatedOrder.fulfillment,
    shipping_total: shippingTotal,
    discount_total: discountTotal,
    subtotal: subtotal,
    grand_total: grandTotal,
    amount_paid: updatedOrder.amount_paid ?? 0,
    customer_note: updatedOrder.customer_note || null,
    ...(updatedOrder.date ? { placed_at: updatedOrder.date } : {}),
    cancel_reason: updatedOrder.cancel_reason || null,
    shipping_method_name: updatedOrder.courier_name || null,
    ...(updatedOrder.courier_consignment_id !== undefined
      ? { courier_consignment_id: updatedOrder.courier_consignment_id || null }
      : {}),
    ...(updatedOrder.courier_tracking_code !== undefined
      ? { courier_tracking_code: updatedOrder.courier_tracking_code || null }
      : {}),
    ...(updatedOrder.courier_tracking_url !== undefined
      ? { courier_tracking_url: updatedOrder.courier_tracking_url || null }
      : {}),
    ...(updatedOrder.courier_invoice !== undefined
      ? { courier_invoice: updatedOrder.courier_invoice || null }
      : {}),
    ...(updatedOrder.courier_payload_snapshot !== undefined
      ? { courier_payload_snapshot: updatedOrder.courier_payload_snapshot || null }
      : {}),
    shipping_address: updatedOrder.address
      ? {
          division: updatedOrder.address.division || "",
          district: updatedOrder.address.district || "",
          address_line: updatedOrder.address.address_line || "",
          phone: normalizedPhone || updatedOrder.phone || "",
          alternative_phone:
            normalizedAltPhone || updatedOrder.alternative_phone || "",
          recipient_name: updatedOrder.customer || "",
        }
      : undefined,
  };

  const { data: updatedDbOrders, error: updateErr } = await client
    .from("orders")
    .update(updatePayload)
    .eq("order_number", orderId)
    .select("id");

  if (updateErr) {
    console.error("[OrderService] Supabase update error:", updateErr);
    throw new DatabaseOperationError(parseDatabaseError(updateErr));
  }

  let orderUuid = updatedDbOrders?.[0]?.id;
  if (!orderUuid) {
    const { data: existingOrder } = await client
      .from("orders")
      .select("id")
      .eq("order_number", orderId)
      .maybeSingle();
    orderUuid = existingOrder?.id;
  }

  if (orderUuid && updatedOrder.attribution && typeof updatedOrder.attribution === "object") {
    const attribution = updatedOrder.attribution as Record<string, unknown>;
    await mergeOrderAttribution(orderUuid, {
      topLevel: attribution,
      metaTracking:
        attribution.meta_tracking && typeof attribution.meta_tracking === "object"
          ? (attribution.meta_tracking as Record<string, unknown>)
          : null,
    });
  }

  if (syncItems && Array.isArray(updatedOrder.items) && orderUuid) {
    const items = updatedOrder.items;
    const isUuid = (value: unknown): value is string =>
      typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

    const rpcItems = items.map((item) => ({
      variant_id: item.variant_id || (item as any).variantId || null,
      quantity: Number(item.quantity) || 0,
    }));
    const allItemsHaveVariants = rpcItems.every((item) => isUuid(item.variant_id));

    if (allItemsHaveVariants) {
      // All variant-backed edits must go through the transactional database RPC.
      // It releases the old reservation, replaces lines, re-prices/weights them,
      // assigns the active warehouse, and recreates reservations for confirmed orders.
      const priceOverrides: Record<string, number> = {};
      for (const item of items) {
        const variantId = item.variant_id || (item as any).variantId;
        const unitPrice = Number(item.unit_price);
        if (isUuid(variantId) && Number.isFinite(unitPrice) && unitPrice >= 0) {
          priceOverrides[variantId] = unitPrice;
        }
      }

      const { data: itemSyncResult, error: itemSyncError } = await client.rpc(
        "set_order_items",
        {
          p_order_id: orderUuid,
          p_items: rpcItems,
          p_price_overrides: priceOverrides,
        }
      );

      if (itemSyncError) {
        console.error("[OrderService] Transactional order item sync failed:", itemSyncError);
        throw new DatabaseOperationError(parseDatabaseError(itemSyncError));
      }
      if (!itemSyncResult || itemSyncResult.success !== true) {
        throw new Error("Order item synchronization did not complete successfully.");
      }

      const { data: syncedItems, error: syncedItemsError } = await client
        .from("order_items")
        .select("*")
        .eq("order_id", orderUuid)
        .order("created_at", { ascending: true });

      if (syncedItemsError) {
        throw new DatabaseOperationError(parseDatabaseError(syncedItemsError));
      }

      resultOrder.items = (syncedItems || []).map((it: any, idx: number) => ({
        id: it.id || `item-${idx}`,
        sku: it.sku,
        product_id: it.product_id,
        product_name: it.product_name,
        variant_name: it.variant_name,
        quantity: Number(it.quantity) || 1,
        unit_price: Number(it.unit_price) || 0,
        line_total: Number(it.line_total ?? it.line_subtotal) || (Number(it.quantity) || 1) * (Number(it.unit_price) || 0),
        variant_id: it.variant_id,
        weight_grams: Number(it.weight_grams) || 0,
        warehouse_id: it.warehouse_id,
        is_combo: Boolean(it.is_combo),
        combo_components: it.combo_components || [],
      }));
    } else {
      // Preserve support for legacy/custom non-variant lines on non-confirmed orders.
      // A confirmed order must never bypass the reservation-aware transactional RPC.
      if (dbStatus === "confirmed") {
        throw new Error(
          "This confirmed order contains a line without a valid product variant. Fix the variant mapping before editing so inventory reservations remain accurate."
        );
      }

      const { data: existingLegacyLines, error: existingLegacyLinesError } = await client
        .from("order_items")
        .select("id")
        .eq("order_id", orderUuid);

      if (existingLegacyLinesError) {
        throw new DatabaseOperationError(parseDatabaseError(existingLegacyLinesError));
      }

      const legacyLineIds = (existingLegacyLines || []).map((line: any) => line.id);
      if (legacyLineIds.length > 0) {
        const { data: linkedShipmentItems, error: linkedShipmentItemsError } = await client
          .from("shipment_items")
          .select("id")
          .in("order_item_id", legacyLineIds)
          .limit(1);

        if (linkedShipmentItemsError) {
          throw new DatabaseOperationError(parseDatabaseError(linkedShipmentItemsError));
        }
        if ((linkedShipmentItems || []).length > 0) {
          throw new Error(
            "This order has shipment history. Its legacy product lines cannot be replaced without valid product variants."
          );
        }
      }

      const { error: delErr } = await client
        .from("order_items")
        .delete()
        .eq("order_id", orderUuid);

      if (delErr) {
        throw new DatabaseOperationError(parseDatabaseError(delErr));
      }

      if (items.length > 0) {
        const candidateVarIds = items
          .map((it) => it.variant_id || (it as any).variantId)
          .filter((id) => isUuid(id));
        const varToProdMap = new Map<string, string>();
        if (candidateVarIds.length > 0) {
          const { data: varsData, error: varsError } = await client
            .from("product_variants")
            .select("id, product_id, weight_grams")
            .in("id", candidateVarIds);
          if (varsError) throw new DatabaseOperationError(parseDatabaseError(varsError));
          (varsData || []).forEach((v: any) => {
            if (v.id && v.product_id) varToProdMap.set(v.id, v.product_id);
          });
        }

        const itemRows = items.map((it) => {
          const variantId = it.variant_id || (it as any).variantId;
          const isVarUuid = isUuid(variantId);
          const rawProdId = it.product_id || (it as any).productId;
          const isProdUuid = isUuid(rawProdId);
          const resolvedProdId = isProdUuid
            ? rawProdId
            : isVarUuid && variantId
            ? varToProdMap.get(variantId) || null
            : null;
          const qty = Math.max(1, Number(it.quantity) || 1);
          const price = Math.max(0, Number(it.unit_price) || 0);
          return {
            order_id: orderUuid,
            product_id: resolvedProdId,
            variant_id: isVarUuid ? variantId : null,
            sku: it.sku || "SKU-ITEM",
            product_name: it.product_name || "Molasses Product",
            variant_name: it.variant_name || "Standard",
            quantity: qty,
            unit_price: price,
            is_combo: Boolean(it.is_combo),
            combo_components: it.combo_components || [],
          };
        });

        const { data: insertedItems, error: insertErr } = await client
          .from("order_items")
          .insert(itemRows)
          .select();

        if (insertErr) {
          throw new DatabaseOperationError(parseDatabaseError(insertErr));
        }

        resultOrder.items = (insertedItems || []).map((it: any, idx: number) => ({
          id: it.id || `item-${idx}`,
          sku: it.sku,
          product_id: it.product_id,
          product_name: it.product_name,
          variant_name: it.variant_name,
          quantity: Number(it.quantity) || 1,
          unit_price: Number(it.unit_price) || 0,
          line_total: (Number(it.quantity) || 1) * (Number(it.unit_price) || 0),
          variant_id: it.variant_id,
          is_combo: Boolean(it.is_combo),
          combo_components: it.combo_components || [],
        }));
      } else {
        resultOrder.items = [];
      }
    }
  }

  if (orderUuid && Array.isArray(deduplicatedNotes)) {
    try {
      const newNotesToInsert = deduplicatedNotes.filter(
        (n) =>
          n &&
          n.text &&
          n.text.trim() &&
          n.type !== "customer" &&
          (!n.id || n.id.startsWith("note-") || !isValidUuid(n.id))
      );

      for (const n of newNotesToInsert) {
        const rawText = n.text
          .trim()
          .replace(/^\[(Delivery|Packaging|Internal|System) Note\]\s*/i, "");
        const dbType =
          n.type === "delivery" || n.type === "delivery_note"
            ? "delivery"
            : n.type === "packaging" || n.type === "packaging_note"
            ? "packaging"
            : n.type === "system" || n.type === "system_note"
            ? "system"
            : "internal";

        await client.from("order_notes").insert({
          order_id: orderUuid,
          order_number: orderId,
          type: dbType,
          author: n.author || authorName || "Admin Staff",
          note: rawText,
          created_at: n.created_at || new Date().toISOString(),
        });
      }

      const { data: dbNotes } = await client
        .from("order_notes")
        .select("*")
        .or(`order_id.eq.${orderUuid},order_number.eq.${orderId}`)
        .order("created_at", { ascending: false });

      if (dbNotes) {
        resultOrder.notes = dbNotes
          .filter((n: any) => n.type !== "customer")
          .map((n: any) => parseDbNoteToDomainInternal(n, orderId));
      }
    } catch (noteErr) {
      console.warn("[OrderService] Notice updating order_notes:", noteErr);
    }
  }

  resultOrder.subtotal = subtotal;
  resultOrder.grand_total = grandTotal;

  if (["confirmed", "processing", "shipped", "delivered", "partially_delivered"].includes(dbStatus)) {
    triggerCapiPurchaseInternal(orderId).catch(() => {});
  }

  return resultOrder;
}
