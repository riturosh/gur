import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inngestSend: vi.fn(),
  mergeAttribution: vi.fn(),
  sendDirect: vi.fn(),
}));

vi.mock("@/lib/inngest/client", () => ({
  inngest: { send: mocks.inngestSend },
}));

vi.mock("@/lib/order-attribution", () => ({
  mergeOrderAttribution: mocks.mergeAttribution,
  recordOrderPurchaseCapiOutcome: vi.fn(),
}));

vi.mock("@/lib/facebook-capi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/facebook-capi")>();
  return { ...actual, sendCapiEvents: mocks.sendDirect };
});

import { dispatchCapiEventWithQueue } from "@/lib/capi-service";

describe("Purchase CAPI queue dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.inngestSend.mockResolvedValue({ ids: ["queued"] });
    mocks.mergeAttribution.mockResolvedValue({});
  });

  it("routes Purchase through meta.capi.event and records queue time without marking it sent", async () => {
    const event = {
      eventName: "Purchase" as const,
      eventId: "RR-ORDER-2",
      actionSource: "website" as const,
      userData: { fbp: "fb.1", fbc: "fb.2" },
    };

    const result = await dispatchCapiEventWithQueue(event, {
      orderTracking: {
        orderId: "22222222-2222-4222-8222-222222222222",
        orderNumber: "RR-ORDER-2",
        eventId: "RR-ORDER-2",
      },
      idempotencyKey: "purchase:22222222:RR-ORDER-2",
    });

    expect(mocks.inngestSend).toHaveBeenCalledWith(expect.objectContaining({
      name: "meta.capi.event",
      data: expect.objectContaining({
        event,
        orderTracking: {
          orderId: "22222222-2222-4222-8222-222222222222",
          orderNumber: "RR-ORDER-2",
          eventId: "RR-ORDER-2",
        },
      }),
      id: "purchase:22222222:RR-ORDER-2",
    }));
    expect(mocks.mergeAttribution).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
      expect.objectContaining({
        metaTracking: expect.objectContaining({
          purchase_event_id: "RR-ORDER-2",
          purchase_queued_at: expect.any(String),
        }),
      })
    );
    const queuedPatch = mocks.mergeAttribution.mock.calls[0][1].metaTracking;
    expect(queuedPatch).not.toHaveProperty("purchase_event_sent_at");
    expect(queuedPatch).not.toHaveProperty("purchase_event_error");
    expect(result).toMatchObject({ success: true, queued: true, eventId: "RR-ORDER-2" });
    expect(mocks.sendDirect).not.toHaveBeenCalled();
  });
});
