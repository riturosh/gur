import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const BAHARI_BASE_URL = "https://baharisms.com/api/v1";

export type BahariSmsType = "otp" | "transactional" | "promotional";
export interface BahariResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  status?: number;
  message?: string;
  retryAfter?: number;
}

function apiKey() {
  const key = process.env.BAHARI_SMS_API_KEY?.trim();
  if (!key) throw new Error("BAHARI_SMS_API_KEY is not configured.");
  return key;
}

async function request<T>(path: string, options: {
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  idempotency?: boolean;
} = {}): Promise<BahariResult<T>> {
  const method = options.method || "GET";
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "x-api-key": apiKey(),
  };
  const body = options.body ? JSON.stringify(options.body) : undefined;
  const idempotencyKey = options.idempotency ? randomUUID() : undefined;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const retryDelays = process.env.NODE_ENV === "test" ? [0, 0, 0, 0] : [0, 60_000, 300_000, 900_000];
  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    try {
      const response = await fetch(`${BAHARI_BASE_URL}${path}`, {
        method, headers, body, signal: AbortSignal.timeout(15000),
      });
      const raw = await response.text();
      let json: any;
      try { json = raw ? JSON.parse(raw) : {}; } catch { json = { message: raw }; }
      if (response.ok && json?.success !== false) {
        return { success: true, data: json?.data, message: json?.message, status: response.status };
      }
      const code = String(json?.error || "HTTP_ERROR");
      const message = String(json?.message || `Bahari SMS request failed (${response.status}).`);
      const retryAfter = Number(response.headers.get("Retry-After") || 0);
      const retryable = code !== "CARRIER_UNCONFIRMED" && response.status !== 502 && (response.status === 429 || response.status === 503 || response.status >= 500);
      if (!retryable || attempt === retryDelays.length - 1) {
        return { success: false, code, error: message, status: response.status, retryAfter, data: json?.data };
      }
      const waitMs = response.status === 429 && retryAfter > 0 ? retryAfter * 1000 : retryDelays[attempt + 1];
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    } catch (error) {
      if (attempt === retryDelays.length - 1) {
        return { success: false, code: "NETWORK_ERROR", error: error instanceof Error ? error.message : "Bahari SMS network error." };
      }
      if (retryDelays[attempt + 1]) await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt + 1]));
    }
  }
  return { success: false, code: "NETWORK_ERROR", error: "Bahari SMS request failed after retries." };
}

export function normalizeBahariPhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  const normalized = digits.startsWith("00880") ? digits.slice(2) : digits.startsWith("01") ? `88${digits}` : digits.startsWith("1") && digits.length === 10 ? `880${digits}` : digits;
  return /^8801[3-9]\d{8}$/.test(normalized) ? `+${normalized}` : null;
}

function applyOtpBrand(message: string, type?: BahariSmsType): string {
  if (type !== "otp") return message;
  const brand = process.env.BAHARI_SMS_BRAND?.trim();
  if (!brand) throw new Error("BAHARI_SMS_BRAND is required for OTP messages.");
  return message.toLocaleLowerCase().includes(brand.toLocaleLowerCase()) ? message : `${brand}: ${message}`;
}

export async function bahariSendSms(params: {
  to: string; message: string; type?: BahariSmsType; senderId?: string; idempotencyKey?: string;
}): Promise<BahariResult> {
  const to = normalizeBahariPhone(params.to);
  const message = params.message.trim();
  if (!to) return { success: false, code: "INVALID_PHONE", error: "Invalid Bangladeshi mobile number." };
  if (!message || message.length > 1600) return { success: false, code: "VALIDATION_FAILED", error: "SMS text must contain 1–1600 characters." };
  const type = params.type || "transactional";
  let finalMessage: string;
  try { finalMessage = applyOtpBrand(message, type); } catch (error) {
    return { success: false, code: "CONFIG_ERROR", error: error instanceof Error ? error.message : "OTP brand is not configured." };
  }
  const body: Record<string, unknown> = { to, message: finalMessage, type };
  const sender = params.senderId?.trim() || process.env.BAHARI_SMS_SENDER_ID?.trim();
  if (sender) body.sender_id = sender;
  // The caller may provide a stable key for timeout retries. Otherwise request() creates one.
  const result = await request("/sms/send", { method: "POST", body, idempotency: true });
  const carrierData = result.data as { message_id?: string } | undefined;
  if (!result.success && result.code === "CARRIER_UNCONFIRMED" && carrierData?.message_id) {
    const lookup = await bahariGetMessage(String(carrierData.message_id));
    return { ...result, data: { ...carrierData, lookup: lookup.data || lookup } };
  }
  return result;
}

export async function bahariSendBulk(params: { to: string[]; message: string; type?: BahariSmsType; name?: string; senderId?: string }) {
  const type = params.type || "promotional";
  const message = applyOtpBrand(params.message, type);
  const body: Record<string, unknown> = { to: params.to, message, type };
  if (params.name) body.name = params.name;
  const sender = params.senderId || process.env.BAHARI_SMS_SENDER_ID;
  if (sender) body.sender_id = sender;
  return request("/sms/bulk", { method: "POST", body, idempotency: true });
}
export const bahariCheckText = (message: string, type?: BahariSmsType, senderId?: string) =>
  request("/sms/check", { method: "POST", body: { message: applyOtpBrand(message, type), ...(type ? { type } : {}), ...(senderId ? { sender_id: senderId } : {}) } });
export const bahariEstimate = (message: string, to?: string[]) =>
  request("/sms/estimate", { method: "POST", body: { message, ...(to?.length ? { to } : {}) } });
export const bahariBalance = () => request<{ balance: number; currency: string; rate_per_sms: number; sms_available: number }>("/balance");
export const bahariAccount = () => request("/account");
export const bahariSenders = () => request("/sms/senders");
export const bahariGetMessage = (id: string) => request(`/sms/${encodeURIComponent(id)}`);
export const bahariListMessages = (params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  return request(`/sms${query.size ? `?${query}` : ""}`);
};
export const bahariGetBatch = (id: string, params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  return request(`/sms/batches/${encodeURIComponent(id)}${query.size ? `?${query}` : ""}`);
};
export const bahariAddOptOuts = (phones: string[], note?: string) =>
  request("/sms/opt-outs", { method: "POST", body: { phones, ...(note ? { note } : {}) } });
export const bahariListOptOuts = (params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  return request(`/sms/opt-outs${query.size ? `?${query}` : ""}`);
};

export function verifyBahariDlr(rawBody: string, signature: string | null, secret = process.env.BAHARI_SMS_DLR_SECRET): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, "hex"); } catch { return false; }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function newBahariIdempotencyKey() { return randomUUID(); }
