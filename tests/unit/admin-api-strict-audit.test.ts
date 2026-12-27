// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditCreate } = vi.hoisted(() => ({ auditCreate: vi.fn() }));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({ auditLog: { create: auditCreate } })),
}));

import { writeAuditLog } from "@/lib/admin-api";

const session = { adminId: "admin-1", username: "admin", role: "SUPER_ADMIN" };

describe("strict admin audit writes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auditCreate.mockResolvedValue({ id: "audit-1" });
  });

  it("propagates audit persistence failure when strict mode is requested", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    auditCreate.mockRejectedValue(new Error("audit store unavailable"));
    try {
      await expect(writeAuditLog({
        session,
        action: "ATTEMPT_UPDATE_PRICING_RATE_CARD",
        entity: "PricingRateCard",
        entityId: "2",
        before: { version: 1 },
        after: { version: 2 },
        strict: true,
      })).rejects.toThrow("audit store unavailable");
      expect(auditCreate).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("keeps existing best-effort behavior for unrelated admin actions", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    auditCreate.mockRejectedValue(new Error("audit store unavailable"));
    try {
      await expect(writeAuditLog({
        session,
        action: "UPDATE_TECHNICIAN",
        entity: "technician",
      })).resolves.toBeUndefined();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("uses trusted edge attribution and redacts private snapshot fields", async () => {
    const userAgent = ["Browser", "Injected", "x".repeat(400)].join(String.fromCharCode(9));
    const req = new Request("https://mekanix.test/api/admin/write", {
      headers: {
        "cf-connecting-ip": "198.51.100.24",
        "x-forwarded-for": "203.0.113.99",
        "user-agent": userAgent,
      },
    });
    await writeAuditLog({
      session,
      action: "UPDATE_CUSTOMER",
      entity: "customer",
      entityId: "customer-1",
      before: {
        id: "customer-1",
        phoneNumber: "+989120000000",
        nationalCode: "0012345678",
        address: "private address",
        status: "ACTIVE",
        wallet: { balance: 900000, status: "ACTIVE" },
      },
      after: { status: "UPDATED", payoutReference: "BANK-REF-123" },
      req,
    });

    const data = auditCreate.mock.calls[0][0].data;
    expect(data.ipAddress).toBe("198.51.100.24");
    expect(data.userAgent).toHaveLength(256);
    expect(data.userAgent).toMatch(/^Browser Injected/);
    expect(data.userAgent).not.toContain(String.fromCharCode(9));
    expect(JSON.parse(data.before)).toEqual({
      id: "customer-1",
      status: "ACTIVE",
      wallet: { status: "ACTIVE" },
    });
    expect(JSON.parse(data.after)).toEqual({ status: "UPDATED", payoutReference: "BANK-REF-123" });
  });

  it("does not attribute production audit records to caller-controlled forwarding headers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const req = new Request("https://mekanix.test/api/admin/write", {
        headers: { "x-forwarded-for": "203.0.113.99" },
      });
      await writeAuditLog({ session, action: "TEST_AUDIT", entity: "test", req });
      expect(auditCreate.mock.calls[0][0].data.ipAddress).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

});
