import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  orderSelect: "",
  smsMessage: "",
  merge: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const query: any = {
        select: (columns: string) => { if (table === "orders") mocks.orderSelect = columns; return query; },
        or: () => query,
        eq: () => query,
        in: () => query,
        maybeSingle: async () => ({
          data: table === "orders" ? {
            id: "11111111-1111-4111-8111-111111111111",
            order_number: "RR-TEST-1",
            public_token: "private-token",
            attribution: {
              meta_tracking: {
                fbp: "fb.1.123",
                fbc: "fb.2.456",
                client_ip_address: "203.0.113.5",
                client_user_agent: "Test UA",
              },
              sms_sent: {},
            },
            shipping_method_name: "Steadfast",
            courier_tracking_code: null,
            courier_consignment_id: null,
            customer_phone: "01712345678",
            grand_total: 500,
          } : null,
          error: null,
        }),
        then: (resolve: any) => Promise.resolve({
          data: table === "site_settings" ? [] : null,
          error: null,
        }).then(resolve),
        insert: async () => ({ error: null }),
      };
      return query;
    },
  }),
}));

vi.mock("@/lib/order-attribution", () => ({
  mergeOrderAttribution: mocks.merge,
}));

import { dispatchOrderStatusSms } from "@/lib/sms/smsbangladesh";

describe("dispatchOrderStatusSms attribution preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SMSBANGLADESH_USER = "test-user";
    process.env.SMSBANGLADESH_PASSWORD = "test-password";
    mocks.merge.mockResolvedValue({});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      text: async () => JSON.stringify({ success: 1, response_code: 100, message: "sent" }),
    }));
  });

  it("selects shipping_method_name, uses it in SMS and records only the SMS delta", async () => {
    await dispatchOrderStatusSms({
      orderId: "11111111-1111-4111-8111-111111111111",
      orderNumber: "RR-TEST-1",
      status: "shipped",
      customerPhone: "01712345678",
    });
    await dispatchOrderStatusSms({
      orderId: "11111111-1111-4111-8111-111111111111",
      orderNumber: "RR-TEST-1",
      status: "confirmed",
      customerPhone: "01712345678",
    });

    expect(mocks.orderSelect).toContain("shipping_method_name");
    expect(mocks.orderSelect).not.toContain("courier_name");
    const fetchMock = vi.mocked(fetch);
    const shippedText = new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("text") || "";
    const confirmedText = new URL(String(fetchMock.mock.calls[1][0])).searchParams.get("text") || "";
    expect(shippedText).toContain("Steadfast");
    expect(confirmedText).toContain("?token=private-token");
    expect(mocks.merge).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      expect.objectContaining({
        smsSent: expect.objectContaining({ shipped: expect.any(String) }),
      })
    );
    expect(mocks.merge.mock.calls[0][1]).not.toHaveProperty("metaTracking");
  });
});
