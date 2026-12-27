// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/gateway/initiate/route";

vi.mock("@/lib/no-store", () => ({ withNoStore: (handler: (...args: never[]) => unknown) => handler }));

describe("legacy VIP gateway initiation", () => {
  it("is unavailable until annual VIP checkout is rebuilt around CommercialPolicy", async () => {
    const request = new Request("https://mekanix.test/api/gateway/initiate", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ purpose: "vip", planId: "plan-gold", idempotencyKey: "x".repeat(24) }),
    });
    const response = await POST(request);
    expect(response.status).toBe(404);
  });
});
