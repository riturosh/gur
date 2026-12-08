import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rpcResult: { data: { source: "existing", meta_tracking: { fbp: "fb.1" }, sms_sent: { placed: "old" } }, error: null as any },
  readResult: { data: { attribution: { source: "existing", meta_tracking: { fbp: "fb.1" }, sms_sent: { placed: "old" } } } as any, error: null as any },
  updateResult: { data: { id: "order-1" } as any, error: null as any },
  updatePayload: null as any,
  updating: false,
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({
    rpc: (...args: any[]) => state.rpc(...args),
    from: () => {
      const query: any = {
        select: () => query,
        eq: () => query,
        is: () => query,
        maybeSingle: () => Promise.resolve(state.updating ? state.updateResult : state.readResult),
        update: (payload: any) => {
          state.updating = true;
          state.updatePayload = payload;
          return query;
        },
      };
      return query;
    },
  }),
}));

import { mergeOrderAttribution } from "@/lib/order-attribution";

describe("mergeOrderAttribution", () => {
  beforeEach(() => {
    state.rpc.mockReset();
    state.rpc.mockResolvedValue(state.rpcResult);
    state.readResult = { data: { attribution: { source: "existing", meta_tracking: { fbp: "fb.1" }, sms_sent: { placed: "old" } } } as any, error: null };
    state.updateResult = { data: { id: "order-1" }, error: null };
    state.updatePayload = null;
    state.updating = false;
  });

  it("uses the atomic RPC and strips nested keys from top-level patches", async () => {
    await mergeOrderAttribution("order-1", {
      topLevel: { source: "web", meta_tracking: { fbp: "wrong" }, sms_sent: { placed: "wrong" } },
      metaTracking: { fbc: "fb.2" },
      smsSent: { shipped: "now" },
    });

    expect(state.rpc).toHaveBeenCalledWith("merge_order_attribution", {
      p_order_id: "order-1",
      p_top_level: { source: "web" },
      p_meta_tracking: { fbc: "fb.2" },
      p_sms_sent: { shipped: "now" },
    });
  });

  it("aborts rather than overwriting when the fallback read fails", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: "RPC unavailable" } });
    state.readResult = { data: null as any, error: { message: "database read failed" } };

    await expect(
      mergeOrderAttribution("order-1", { topLevel: { sms_sent: { placed: "new" } } })
    ).rejects.toThrow("read failed");
    expect(state.updatePayload).toBeNull();
  });

  it("aborts the fallback when a concurrent writer changes the row", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: "RPC unavailable" } });
    state.updateResult = { data: null as any, error: null };

    await expect(
      mergeOrderAttribution("order-1", { smsSent: { confirmed: "new" } })
    ).rejects.toThrow("concurrent change");
    expect(state.updatePayload.attribution.meta_tracking.fbp).toBe("fb.1");
    expect(state.updatePayload.attribution.sms_sent.placed).toBe("old");
  });
});
