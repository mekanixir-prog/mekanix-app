// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/vip/subscribe/route";

vi.mock("@/lib/no-store", () => ({ withNoStore: (handler: (...args: never[]) => unknown) => handler }));

describe("legacy VIP subscription endpoint", () => {
  it("cannot activate a subscription from legacy VipPlan price rows", async () => {
    const request = new Request("https://mekanix.test/api/vip/subscribe", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ planId: "plan-gold", paymentId: "payment-1" }),
    });
    const response = await POST(request);
    expect(response.status).toBe(404);
  });
});
