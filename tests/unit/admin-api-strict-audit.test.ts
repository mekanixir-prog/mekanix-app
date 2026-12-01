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

  it("does not trust caller-controlled X-Forwarded-For in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const req = new Request("https://mekanix.test/api/admin/write", {
        headers: { "x-forwarded-for": "203.0.113.99, 198.51.100.25" },
      });

      expect(getClientId(req)).toBe("anonymous");
      await writeAuditLog({ session, action: "TEST_AUDIT_IP", entity: "test", req });

      expect(auditCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ ipAddress: null }),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stores a null audit IP when no trusted client address is available", async () => {
    const req = new Request("https://mekanix.test/api/admin/write");

    await writeAuditLog({ session, action: "TEST_AUDIT_IP", entity: "test", req });

    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ ipAddress: null }),
    });
  });
  it("redacts Sheba, card, balance, and amount fields before persisting admin audit snapshots", async () => {
    await writeAuditLog({
      session,
      action: "ATTEMPT_WITHDRAWAL_PAID",
      entity: "withdrawalRequest",
      entityId: "withdrawal-1",
      before: {
        id: "withdrawal-1",
        status: "APPROVED",
        shebaNumber: "IR000000000000000000000000",
        cardNumber: "0000-0000-0000-0000",
        amount: 125000,
        wallet: { balance: 900000, status: "ACTIVE" },
      },
      after: { status: "PAID", payoutReference: "BANK-REF-123" },
    });

    const data = auditCreate.mock.calls[0][0].data;
    expect(JSON.parse(data.before)).toEqual({
      id: "withdrawal-1",
      status: "APPROVED",
      wallet: { status: "ACTIVE" },
    });
    expect(JSON.parse(data.after)).toEqual({
      status: "PAID",
      payoutReference: "BANK-REF-123",
    });
    expect(redactAuditSnapshot({ nested: { shebaNumber: "IR-secret", safe: true }, corporateTaxId: "123", separatePolicy: true })).toEqual({
      nested: { safe: true },
      corporateTaxId: "123",
      separatePolicy: true,
    });
  });

  it("preserves Date values as ISO timestamps while redacting sensitive fields", async () => {
    const timestamp = new Date("2026-11-30T06:00:00.000Z");
    await writeAuditLog({
      session,
      action: "UPDATE_TEST",
      entity: "test",
      before: { status: "PENDING", createdAt: timestamp, amount: 10 },
    });
    const data = auditCreate.mock.calls[0][0].data;
    expect(JSON.parse(data.before)).toEqual({
      status: "PENDING",
      createdAt: "2026-11-30T06:00:00.000Z",
    });
  });

  it("redacts personal contact and identity fields from audit snapshots", async () => {
    await writeAuditLog({
      session,
      action: "UPDATE_CUSTOMER",
      entity: "customer",
      entityId: "customer-1",
      before: {
        id: "customer-1",
        phoneNumber: "+989120000000",
        emailAddress: "customer@example.test",
        nationalCode: "0012345678",
        address: "private address",
        postalCode: "1234567890",
        userId: "user-private-id",
        customerId: "customer-private-id",
        technicianId: "technician-private-id",
        latitude: 35.7,
        longitude: 51.4,
        birthDate: "1990-01-01",
        fullName: "Private Customer",
        firstName: "Private",
        lastName: "Customer",
        displayName: "Private Customer",
        username: "private-user",
        city: "Tehran",
        plateNumber: "12A345-67",
        apiKey: "private-api-key",
        privateKey: "private-signing-key",
        paymentGatewayPayload: { cardNumber: "0000-0000-0000-0000" },
        status: "ACTIVE",
      },
    });
    const data = auditCreate.mock.calls[0][0].data;
    expect(JSON.parse(data.before)).toEqual({ id: "customer-1", status: "ACTIVE" });
  });

  it("bounds nested audit snapshots and safely serializes BigInt and cyclic values", async () => {
    const cyclic: Record<string, unknown> = { id: "safe" };
    cyclic.self = cyclic;
    await writeAuditLog({
      session,
      action: "UPDATE_TEST",
      entity: "test",
      before: {
        id: "bounded",
        largeInteger: BigInt("9007199254740993"),
        cyclic,
        items: Array.from({ length: 60 }, (_, index) => ({ index })),
      },
    });
    const data = auditCreate.mock.calls[0][0].data;
    const parsed = JSON.parse(data.before);
    expect(parsed.largeInteger).toBe("9007199254740993");
    expect(parsed.cyclic.self).toBe("[REDACTED]");
    expect(parsed.items).toHaveLength(50);
  });

  it("redacts bank account and session identifiers without discarding shared safe objects", () => {
    const shared = { label: "safe" };
    expect(redactAuditSnapshot({
      first: shared,
      second: shared,
      bankAccount: "IR-private-account",
      bankAccountNumber: "000000",
      sessionId: "session-secret",
      sessionKey: "key-secret",
    })).toEqual({
      first: { label: "safe" },
      second: { label: "safe" },
    });
  });

  it("normalizes and bounds untrusted User-Agent metadata before writing audit records", async () => {
    const req = new Request("https://mekanix.test/api/admin/write", {
      headers: { "user-agent": `Browser\tInjected ${"x".repeat(400)}` },
    });
    await writeAuditLog({ session, action: "TEST_AUDIT_UA", entity: "test", req });

    const userAgent = auditCreate.mock.calls[0][0].data.userAgent as string;
    expect(userAgent).toHaveLength(256);
    expect(userAgent).toMatch(/^Browser Injected/);
    expect(userAgent).not.toContain("\t");
  });

});
