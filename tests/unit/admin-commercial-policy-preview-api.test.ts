// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  csrf: vi.fn(),
  getPolicy: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: mocks.admin,
  hasValidAdminCookieCsrf: mocks.csrf,
}));
vi.mock("@/lib/commercial-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/commercial-policy")>();
  return { ...actual, getCommercialPolicy: mocks.getPolicy };
});

import { POST } from "@/app/api/admin-panel/commercial-policy/preview/route";
import { DEFAULT_COMMERCIAL_POLICY } from "@/lib/commercial-policy";

const input = {
  assetClass: "passenger",
  serviceCode: "diagnostic",
  laborIrr: 100_000,
  emergencySurchargeIrr: 20_000,
  laborDiscountIrr: 10_000,
  taxableServiceBaseIrr: 80_000,
};

function request(body: unknown) {
  return new Request("https://mekanix.test/api/admin-panel/commercial-policy/preview", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://mekanix.test" },
    body: JSON.stringify(body),
  });
}

describe("admin commercial policy preview API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admin.mockResolvedValue({ adminId: "admin-1", username: "admin", role: "ADMIN" });
    mocks.csrf.mockReturnValue(true);
    mocks.getPolicy.mockResolvedValue(DEFAULT_COMMERCIAL_POLICY);
  });

  it("requires an authenticated admin and does not read policy when unauthenticated", async () => {
    mocks.admin.mockResolvedValue(null);
    const response = await POST(request({ input }));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.getPolicy).not.toHaveBeenCalled();
  });

  it("rejects invalid cookie CSRF before reading policy", async () => {
    mocks.csrf.mockReturnValue(false);
    const response = await POST(request({ input }));
    expect(response.status).toBe(403);
    expect(mocks.getPolicy).not.toHaveBeenCalled();
  });

  it("returns a non-cacheable preview from the persisted policy without writes", async () => {
    const response = await POST(request({ input }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.mode).toBe("PREVIEW_ONLY");
    expect(body.executable).toBe(false);
    expect(body.policyVersion).toBe(DEFAULT_COMMERCIAL_POLICY.version);
    expect(body.commission.previewAmountIrr).toBe(13_200);
    expect(body.tax.classification).toBe("UNCLASSIFIED");
    expect(mocks.getPolicy).toHaveBeenCalledTimes(1);
  });

  it("rejects fractional, negative and inconsistent input before policy access", async () => {
    for (const invalid of [
      { ...input, laborIrr: 1.5 },
      { ...input, emergencySurchargeIrr: -1 },
      { ...input, laborDiscountIrr: input.laborIrr + 1 },
      { ...input, assetClass: "unknown" },
    ]) {
      const response = await POST(request({ input: invalid }));
      expect(response.status).toBe(400);
    }
    expect(mocks.getPolicy).not.toHaveBeenCalled();
  });

  it("rejects a missing input object", async () => {
    const response = await POST(request({}));
    expect(response.status).toBe(400);
    expect(mocks.getPolicy).not.toHaveBeenCalled();
  });

  it("fails closed when the persisted policy cannot be read or validated", async () => {
    mocks.getPolicy.mockRejectedValue(new Error("corrupt persisted policy"));
    const response = await POST(request({ input }));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
