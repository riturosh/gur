import { inngest } from "@/lib/inngest/client";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * Steadfast webhook is the primary real-time channel. This scheduled poller is
 * the recovery channel for missed callbacks and keeps the admin order timeline
 * in sync. Steadfast caches status responses for about 60 seconds, so polling
 * every five minutes avoids wasteful repeated requests.
 */
export const steadfastStatusSyncCronFunction = inngest.createFunction(
  {
    id: "steadfast-status-sync-cron",
    name: "Steadfast Courier Status Recovery Sync",
    retries: 2,
    triggers: [{ cron: "*/5 * * * *" }],
    concurrency: { limit: 1 },
  },
  async ({ step }) => {
    const baseUrl = (process.env.STEADFAST_BASE_URL || "https://portal.packzy.com/api/v1").replace(/\/$/, "");
    const apiKey = (process.env.STEADFAST_API_KEY || "").trim();
    const secretKey = (process.env.STEADFAST_SECRET_KEY || "").trim();
    const webhookToken = (process.env.STEADFAST_WEBHOOK_TOKEN || secretKey).trim();
    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || "https://www.riturosh.shop").replace(/\/$/, "");

    if (!apiKey || !secretKey || !webhookToken) {
      return { success: false, skipped: true, reason: "Steadfast API credentials or webhook token are not configured." };
    }

    const client = getSupabaseAdmin();
    const orders = await step.run("load-open-steadfast-orders", async () => {
      const { data, error } = await client
        .from("orders")
        .select("id, order_number, status, payment_status, courier_consignment_id, courier_invoice, courier_tracking_code")
        .in("status", ["processing", "shipped"])
        .not("courier_consignment_id", "is", null)
        .order("updated_at", { ascending: true })
        .limit(100);
      if (error) throw error;
      return data || [];
    });

    let checked = 0;
    let changed = 0;
    let failed = 0;
    const outcomes: Array<{ order: string; status: string; result: string }> = [];

    for (const order of orders) {
      const outcome = await step.run("sync-" + order.id, async () => {
        try {
          const response = await fetch(
            baseUrl + "/status_with_return_status_by_cid/" + encodeURIComponent(String(order.courier_consignment_id)),
            {
              method: "GET",
              headers: { "Api-Key": apiKey, "Secret-Key": secretKey, Accept: "application/json" },
              cache: "no-store",
              signal: AbortSignal.timeout(15000),
            }
          );
          if (!response.ok) throw new Error("Steadfast status API returned HTTP " + response.status);
          const body = await response.json();
          const deliveryStatus = String(body.delivery_status || "").toLowerCase().trim();
          const returnStatus = String(body.return_status || "").toLowerCase().trim();
          if (!deliveryStatus || Number(body.status) !== 200) {
            return { order: order.order_number, status: deliveryStatus || "unknown", result: "no_status" };
          }

          if (["delivered", "partial_delivered", "cancelled"].includes(deliveryStatus)) {
            // Do not mark a cancelled shipment as returned until Steadfast
            // confirms the parcel has physically reached the merchant.
            if (
              deliveryStatus === "cancelled" &&
              !returnStatus.endsWith("_return_received")
            ) {
              const checkpoint = "Steadfast return status: " + (returnStatus || "awaiting_return_confirmation");
              const { data: latest } = await client
                .from("order_events")
                .select("message")
                .eq("order_id", order.id)
                .eq("event_type", "courier_return_progress")
                .order("created_at", { ascending: false })
                .limit(1)
                .maybeSingle();
              if (latest?.message !== checkpoint) {
                const { error } = await client.from("order_events").insert({
                  order_id: order.id,
                  event_type: "courier_return_progress",
                  from_value: order.status,
                  to_value: order.status,
                  message: checkpoint,
                  actor_id: null,
                });
                if (error) throw error;
                return { order: order.order_number, status: deliveryStatus, result: "return_progress_added" };
              }
              return { order: order.order_number, status: deliveryStatus, result: "awaiting_return" };
            }

            if (deliveryStatus === "partial_delivered") {
              const { data: prior } = await client
                .from("order_events")
                .select("id")
                .eq("order_id", order.id)
                .eq("event_type", "courier_status_partial_delivered")
                .limit(1)
                .maybeSingle();
              if (prior) {
                if (returnStatus) {
                  const checkpoint = "Steadfast partial-return status: " + returnStatus;
                  const { data: latest } = await client
                    .from("order_events")
                    .select("message")
                    .eq("order_id", order.id)
                    .eq("event_type", "courier_return_progress")
                    .order("created_at", { ascending: false })
                    .limit(1)
                    .maybeSingle();
                  if (latest?.message !== checkpoint) {
                    const { error } = await client.from("order_events").insert({
                      order_id: order.id,
                      event_type: "courier_return_progress",
                      from_value: order.status,
                      to_value: order.status,
                      message: checkpoint,
                      actor_id: null,
                    });
                    if (error) throw error;
                    return { order: order.order_number, status: deliveryStatus, result: "return_progress_added" };
                  }
                }
                return { order: order.order_number, status: deliveryStatus, result: "already_recorded" };
              }
            }

            const callback = await fetch(siteUrl + "/api/steadfast-webhook", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + webhookToken,
                "Idempotency-Key": "steadfast-poll:" + order.id + ":" + deliveryStatus,
              },
              body: JSON.stringify({
                notification_type: "delivery_status",
                consignment_id: order.courier_consignment_id,
                invoice: order.courier_invoice || order.order_number,
                tracking_code: order.courier_tracking_code,
                status: deliveryStatus,
                return_status: returnStatus || null,
                tracking_message: returnStatus
                  ? "Courier return status: " + returnStatus
                  : "Status recovered from Steadfast API polling.",
                updated_at: new Date().toISOString(),
              }),
              cache: "no-store",
              signal: AbortSignal.timeout(20000),
            });
            const result = await callback.json().catch(() => ({}));
            if (!callback.ok || result.success === false) {
              throw new Error("Webhook status processor failed: " + (result.error || result.reason || callback.status));
            }
            return { order: order.order_number, status: deliveryStatus, result: "updated" };
          }

          // Record only changed intermediate tracking states, not one duplicate every five minutes.
          const { data: latest } = await client
            .from("order_events")
            .select("message")
            .eq("order_id", order.id)
            .eq("event_type", "courier_tracking_step")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          const checkpoint = "Steadfast status: " + deliveryStatus;
          if (latest?.message !== checkpoint) {
            const { error } = await client.from("order_events").insert({
              order_id: order.id,
              event_type: "courier_tracking_step",
              from_value: order.status,
              to_value: order.status,
              message: checkpoint + (body.return_status ? " • " + body.return_status : ""),
              actor_id: null,
            });
            if (error) throw error;
            return { order: order.order_number, status: deliveryStatus, result: "checkpoint_added" };
          }
          return { order: order.order_number, status: deliveryStatus, result: "unchanged" };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error("[Steadfast Status Sync] Failed for order " + order.order_number + ":", message);
          return { order: order.order_number, status: "error", result: message };
        }
      });

      checked += 1;
      if (outcome.result === "updated" || outcome.result === "checkpoint_added") changed += 1;
      if (outcome.status === "error") failed += 1;
      outcomes.push(outcome);
    }

    return { success: true, checked, changed, failed, outcomes };
  }
);
