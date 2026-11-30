// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditCreate } = vi.hoisted(() => ({ auditCreate: vi.fn() }));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({ auditLog: { create: auditCreate } })),
}));

import { writeAuditLog } from "@/lib/admin-api";
import { getClientId } from "@/lib/client-ip";
import { redactAuditSnapshot } from "@/lib/audit-redaction";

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

  it("records the Cloudflare edge IP instead of a spoofable X-Forwarded-For prefix", async () => {
    const req = new Request("https://mekanix.test/api/admin/write", {
      headers: {
        "cf-connecting-ip": "198.51.100.24",
        "x-forwarded-for": "203.0.113.99, 198.51.100.24",
        "user-agent": "audit-test",
      },
    });

    expect(getClientId(req)).toBe("198.51.100.24");
    await writeAuditLog({ session, action: "TEST_AUDIT_IP", entity: "test", req });

    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ ipAddress: "198.51.100.24", userAgent: "audit-test" }),
    });
  });

  it("uses the right-most forwarded hop when Cloudflare's edge header is absent", async () => {
    const req = new Request("https://mekanix.test/api/admin/write", {
      headers: { "x-forwarded-for": "203.0.113.99, 198.51.100.25" },
    });

    expect(getClientId(req)).toBe("198.51.100.25");
    await writeAuditLog({ session, action: "TEST_AUDIT_IP", entity: "test", req });

    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ ipAddress: "198.51.100.25" }),
    });
  });

  it("stores a null audit IP when no trusted client address is available", async () => {
    const req = new Request("https://mekanix.test/api/admin/write");

    await writeAuditLog({ session, action: "TEST_AUDIT_IP", entity: "test", req });

    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ ipAddress: null }),
    });
  });
});
