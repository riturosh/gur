import { getSupabaseAdmin } from "@/lib/supabase/admin";

export interface OrderAttributionMergeInput {
  topLevel?: Record<string, unknown>;
  metaTracking?: Record<string, unknown> | null;
  smsSent?: Record<string, unknown> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stripNestedAttributionKeys(
  value: Record<string, unknown> | undefined
): Record<string, unknown> {
  const clean = { ...(value || {}) };
  delete clean.meta_tracking;
  delete clean.sms_sent;
  return clean;
}

/**
 * Atomically merges order attribution through a SECURITY DEFINER RPC.
 * If the RPC is unavailable, use a compare-and-swap update; never fall back
 * to a blind overwrite when the read fails or the row changes concurrently.
 */
export async function mergeOrderAttribution(
  orderId: string,
  input: OrderAttributionMergeInput
): Promise<Record<string, unknown>> {
  if (!orderId) throw new Error("mergeOrderAttribution requires an order UUID");

  const client = getSupabaseAdmin();
  const topLevel = stripNestedAttributionKeys(input.topLevel);
  const metaTracking = isRecord(input.metaTracking)
    ? Object.fromEntries(
        Object.entries(input.metaTracking).filter(([, value]) => value !== null && value !== undefined)
      )
    : null;
  const smsSent = isRecord(input.smsSent) ? input.smsSent : null;

  const { data: merged, error: rpcError } = await client.rpc(
    "merge_order_attribution",
    {
      p_order_id: orderId,
      p_top_level: topLevel,
      p_meta_tracking: metaTracking,
      p_sms_sent: smsSent,
    }
  );

  if (!rpcError && isRecord(merged)) return merged;

  console.warn(
    "[OrderAttribution] Atomic merge RPC unavailable; attempting read-verified fallback:",
    rpcError?.message || "Unexpected RPC response"
  );

  const { data: row, error: readError } = await client
    .from("orders")
    .select("attribution")
    .eq("id", orderId)
    .maybeSingle();

  if (readError || !row) {
    throw new Error(
      `Cannot safely merge order attribution: read failed: ${readError?.message || "order not found"}`
    );
  }

  const current = isRecord(row.attribution) ? row.attribution : {};
  const next: Record<string, unknown> = { ...current, ...topLevel };
  if (metaTracking) {
    next.meta_tracking = {
      ...(isRecord(current.meta_tracking) ? current.meta_tracking : {}),
      ...metaTracking,
    };
  }
  if (smsSent) {
    next.sms_sent = {
      ...(isRecord(current.sms_sent) ? current.sms_sent : {}),
      ...smsSent,
    };
  }

  let update = client
    .from("orders")
    .update({ attribution: next })
    .eq("id", orderId);
  update = row.attribution == null
    ? update.is("attribution", null)
    : update.eq("attribution", JSON.stringify(current));

  const { data: updated, error: updateError } = await update
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    throw new Error(
      `Safe attribution fallback aborted (concurrent change or update failure): ${updateError?.message || "row changed"}`
    );
  }

  return next;
}

export async function recordOrderPurchaseCapiOutcome(
  orderId: string,
  outcome: { success: boolean; eventId: string; error?: string; sentAt?: string }
): Promise<void> {
  const now = outcome.sentAt || new Date().toISOString();
  await mergeOrderAttribution(orderId, {
    metaTracking: {
      purchase_event_id: outcome.eventId,
      ...(outcome.success ? { purchase_event_sent_at: now, purchase_event_error: "" } : {
        purchase_event_error: outcome.error || "Meta CAPI dispatch failed",
      }),
      purchase_dispatched_at: now,
    },
  });
}
