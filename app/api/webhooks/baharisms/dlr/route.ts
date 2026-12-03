import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { verifyBahariDlr } from "@/lib/sms/baharisms";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-bahari-signature");
  if (!verifyBahariDlr(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid delivery report signature." }, { status: 401 });
  }

  let payload: any;
  try { payload = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  if (payload?.event !== "sms.dlr" || typeof payload?.message_id !== "string") {
    return NextResponse.json({ error: "Unsupported delivery report." }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const status = String(payload.delivery_status || payload.status || "").toUpperCase();
  const isDelivered = status === "DELIVERED" || status === "DELIVRD";
  const { error } = await supabase.from("sms_logs").update({
    delivery_status: status || null,
    delivered_at: payload.delivered_at || null,
    failed_at: payload.failed_at || null,
    api_response: payload,
    is_success: isDelivered,
    error_message: isDelivered ? null : (payload.error_code || status || "Delivery failed"),
  }).eq("gateway", "baharisms").eq("bahari_message_id", payload.message_id);

  if (error) {
    console.error("[BahariSMS DLR] Could not update SMS log:", error.message);
    return NextResponse.json({ error: "Could not persist delivery report." }, { status: 500 });
  }
  return new NextResponse(null, { status: 204 });
}
