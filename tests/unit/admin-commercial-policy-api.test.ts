// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  create: vi.fn(),
  audit: vi.fn(),
  admin: vi.fn(),
  csrf: vi.fn(),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    platformSetting: {
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
      create: mocks.create,
    },
  })),
}));
vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: mocks.admin,
  hasValidAdminCookieCsrf: mocks.csrf,
}));
vi.mock("@/lib/admin-api", () => ({ writeAuditLog: mocks.audit }));

import { GET, PUT } from "@/app/api/admin-panel/commercial-policy/route";
import { DEFAULT_COMMERCIAL_POLICY, COMMERCIAL_POLICY_KEY } from "@/lib/commercial-policy";

const root = { adminId: "root-1", username: "root", role: "SUPER_ADMIN" };
const stored = JSON.stringify({ current: DEFAULT_COMMERCIAL_POLICY, history: [] });

function request(body: unknown) {
  return new Request("https://mekanix.test/api/admin-panel/commercial-policy", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://mekanix.test" },
    body: JSON.stringify(body),
  });
}

describe("admin commercial policy API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.csrf.mockReturnValue(true);
    mocks.audit.mockResolvedValue(undefined);
    mocks.create.mockResolvedValue({});
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.findUnique.mockResolvedValue(null);
  });

  it("requires authentication for reads", async () => {
    mocks.admin.mockResolvedValue(null);
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/commercial-policy"));
    expect(response.status).toBe(401);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("denies ordinary admins before reading or writing", async () => {
    mocks.admin.mockResolvedValue({ adminId: "admin-1", username: "admin", role: "ADMIN" });
    const response = await PUT(request({ policy: DEFAULT_COMMERCIAL_POLICY, expectedVersion: 1 }));
    expect(response.status).toBe(403);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects a policy write without explicit IRR metadata", async () => {
    mocks.admin.mockResolvedValue(root);
    const { currency: _currency, displayCurrency: _displayCurrency, ...missingUnit } = DEFAULT_COMMERCIAL_POLICY;
    const response = await PUT(request({ policy: missingUnit, expectedVersion: 1 }));
    expect(response.status).toBe(400);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("persists a versioned policy only after strict audit succeeds", async () => {
    mocks.admin.mockResolvedValue(root);
    const response = await PUT(request({ policy: DEFAULT_COMMERCIAL_POLICY, expectedVersion: 1 }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.current.version).toBe(2);
    expect(body.history).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "ATTEMPT_UPDATE_COMMERCIAL_POLICY",
      strict: true,
    }));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ key: COMMERCIAL_POLICY_KEY }),
    }));
  });

  it("blocks persistence when audit logging fails", async () => {
    mocks.admin.mockResolvedValue(root);
    mocks.audit.mockRejectedValue(new Error("audit unavailable"));
    const response = await PUT(request({ policy: DEFAULT_COMMERCIAL_POLICY, expectedVersion: 1 }));
    expect(response.status).toBe(503);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects a stale version and uses compare-and-set for updates", async () => {
    mocks.admin.mockResolvedValue(root);
    mocks.findUnique.mockResolvedValueOnce({ value: stored });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    const response = await PUT(request({ policy: DEFAULT_COMMERCIAL_POLICY, expectedVersion: 1 }));
    expect(response.status).toBe(409);
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: COMMERCIAL_POLICY_KEY, value: stored },
    }));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rejects cookie-authenticated mutations with invalid CSRF context", async () => {
    mocks.admin.mockResolvedValue(root);
    mocks.csrf.mockReturnValue(false);
    const response = await PUT(request({ policy: DEFAULT_COMMERCIAL_POLICY, expectedVersion: 1 }));
    expect(response.status).toBe(403);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("upgrades the policy shape for the admin view while preserving the original v1 record", async () => {
    mocks.admin.mockResolvedValue({ adminId: "admin-1", username: "admin", role: "ADMIN" });
    const legacy = { ...DEFAULT_COMMERCIAL_POLICY, schemaVersion: 1, vip: {
      enabled: false, autoRenew: false, refundMode: "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS", freePeriodicVisitsPerYear: 4,
    } };
    mocks.findUnique.mockResolvedValueOnce({ value: JSON.stringify({ current: legacy, history: [] }) });
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/commercial-policy"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.current.schemaVersion).toBe(2);
    expect(body.current.vip.annualPassengerPriceIrr).toBe(18_000_000);
    expect(body.current.vip.annualHeavyPriceIrr).toBe(60_000_000);
    expect(body.history[0]).toMatchObject({ schemaVersion: 1 });
  });

  it("returns the draft defaults to an authenticated reader when no record exists", async () => {
    mocks.admin.mockResolvedValue({ adminId: "admin-1", username: "admin", role: "ADMIN" });
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/commercial-policy"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.current.commission.passengerRateBps).toBe(1200);
    expect(body.current.tax.enabled).toBe(false);
  });

});
