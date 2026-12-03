import { afterEach, describe, expect, it, vi } from "vitest";
import { bahariSendSms, bahariBalance } from "@/lib/sms/baharisms";

const success = (data: any = { message_id: "11111111-1111-4111-8111-111111111111", cost: 0.35, status: "QUEUED" }) =>
  new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } });
const failure = (status: number, error: string, message: string) =>
  new Response(JSON.stringify({ success: false, error, message }), { status, headers: { "Content-Type": "application/json" } });

describe("BahariSMS client", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it("sends one SMS with x-api-key, Idempotency-Key and normalized BD number", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    const fetchMock = vi.fn().mockResolvedValue(success());
    vi.stubGlobal("fetch", fetchMock);
    const result = await bahariSendSms({ to: "01700000000", message: "ঋতুরস: অর্ডার গ্রহণ করা হয়েছে" });
    expect(result.success).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/sms/send");
    expect(init.headers["x-api-key"]).toBe("test-secret");
    expect(init.headers["Idempotency-Key"]).toBeTruthy();
    expect(JSON.parse(init.body).to).toBe("+8801700000000");
  });
  it("returns refused-message 422 without retry", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    const fetchMock = vi.fn().mockResolvedValue(failure(422, "OTP_BRAND_REQUIRED", "Add brand"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await bahariSendSms({ to: "01700000000", message: "Your code is 1234", type: "otp" });
    expect(result.status).toBe(422);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("returns insufficient-balance 402 without retry", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    const fetchMock = vi.fn().mockResolvedValue(failure(402, "INSUFFICIENT_BALANCE", "Top up"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await bahariSendSms({ to: "01700000000", message: "Order update" });
    expect(result.status).toBe(402);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("retries 429 and preserves the same idempotency key", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    const fetchMock = vi.fn().mockResolvedValueOnce(failure(429, "RATE_LIMITED", "Wait")).mockResolvedValueOnce(success());
    vi.stubGlobal("fetch", fetchMock);
    const result = await bahariSendSms({ to: "01700000000", message: "Order update" });
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]);
  });
  it("retries a network timeout using the same idempotency key", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(success());
    vi.stubGlobal("fetch", fetchMock);
    const result = await bahariSendSms({ to: "01700000000", message: "Order update" });
    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]);
  });
  it("reads account balance", async () => {
    vi.stubEnv("BAHARI_SMS_API_KEY", "test-secret");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success({ balance: 10, currency: "BDT" })));
    const result = await bahariBalance();
    expect(result.success).toBe(true);
    expect(result.data?.balance).toBe(10);
  });
});
