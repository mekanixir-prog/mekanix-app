import { describe, expect, it, vi } from "vitest";
import { getClientId, getSafeUserAgent } from "@/lib/client-ip";
import { redactAuditSnapshot } from "@/lib/audit-redaction";

describe("audit metadata hardening", () => {
  it("uses the Cloudflare edge IP and ignores spoofable forwarding prefixes", () => {
    const req = new Request("https://mekanix.test", {
      headers: {
        "cf-connecting-ip": "198.51.100.24",
        "x-forwarded-for": "203.0.113.99, 198.51.100.24",
      },
    });
    expect(getClientId(req)).toBe("198.51.100.24");
  });

  it("does not trust X-Forwarded-For in production without a trusted edge IP", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const req = new Request("https://mekanix.test", {
        headers: { "x-forwarded-for": "203.0.113.99, 198.51.100.25" },
      });
      expect(getClientId(req)).toBe("anonymous");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the right-most forwarding hop as a development-only fallback", () => {
    vi.stubEnv("NODE_ENV", "test");
    const req = new Request("https://mekanix.test", {
      headers: { "x-forwarded-for": "203.0.113.99, 198.51.100.25" },
    });
    expect(getClientId(req)).toBe("198.51.100.25");
  });

  it("normalizes control characters and caps User-Agent metadata", () => {
    const req = new Request("https://mekanix.test", {
      headers: { "user-agent": ["Browser", "Injected", "x".repeat(400)].join(String.fromCharCode(9)) },
    });
    const value = getSafeUserAgent(req);
    expect(value).toHaveLength(256);
    expect(value).toMatch(/^Browser Injected/);
    expect(value).not.toContain(String.fromCharCode(9));
  });

  it("redacts nested personal, credential and financial fields with bounded traversal", () => {
    const shared = { label: "safe" };
    const cyclic: Record<string, unknown> = { id: "safe" };
    cyclic.self = cyclic;
    const value = redactAuditSnapshot({
      status: "ACTIVE",
      technicianUserId: "tech-user-1",
      customerUserId: "customer-user-1",
      adminUserId: "admin-user-1",
      phoneNumber: "+989120000000",
      nationalCode: "0012345678",
      shebaNumber: "IR-secret",
      amount: 125000,
      first: shared,
      second: shared,
      cyclic,
      largeInteger: BigInt("9007199254740993"),
      items: Array.from({ length: 60 }, (_, index) => ({ index })),
    }) as Record<string, unknown>;

    expect(value).toMatchObject({
      status: "ACTIVE",
      first: { label: "safe" },
      second: { label: "safe" },
      largeInteger: "9007199254740993",
    });
    expect(value).not.toHaveProperty("technicianUserId");
    expect(value).not.toHaveProperty("customerUserId");
    expect(value).not.toHaveProperty("adminUserId");
    expect(value).not.toHaveProperty("phoneNumber");
    expect(value).not.toHaveProperty("nationalCode");
    expect(value).not.toHaveProperty("shebaNumber");
    expect(value).not.toHaveProperty("amount");
    expect((value.cyclic as Record<string, unknown>).self).toBe("[REDACTED]");
    expect(value.items).toHaveLength(50);
  });

  it("does not copy prototype mutation keys into audit snapshots", () => {
    const hostile = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},"safe":{"__proto__":{"nestedPolluted":true},"value":"ok"}}',
    ) as Record<string, unknown>;

    const value = redactAuditSnapshot(hostile) as Record<string, unknown>;
    const safe = value.safe as Record<string, unknown>;

    expect(safe.value).toBe("ok");
    expect(Object.prototype.hasOwnProperty.call(value, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(value, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(value, "prototype")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(safe, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).nestedPolluted).toBeUndefined();
  });

  it("serializes dates and bounds strings and object traversal", () => {
    const date = new Date("2026-11-30T06:00:00.000Z");
    const value = redactAuditSnapshot({
      createdAt: date,
      label: "x".repeat(700),
      nested: { ok: true },
    }) as Record<string, unknown>;
    expect(value.createdAt).toBe("2026-11-30T06:00:00.000Z");
    expect(value.label).toHaveLength(500);
  });
});
