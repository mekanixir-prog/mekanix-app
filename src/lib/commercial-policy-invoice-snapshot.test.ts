import { describe, expect, it } from "vitest";
import { DEFAULT_COMMERCIAL_POLICY } from "@/lib/commercial-policy";
import { buildCommercialPolicyInvoiceSnapshot } from "@/lib/commercial-policy-invoice-snapshot";

function storedPolicy(overrides: Record<string, unknown> = {}) {
  const current = {
    ...structuredClone(DEFAULT_COMMERCIAL_POLICY),
    ...overrides,
  };
  return JSON.stringify({ current, history: [] });
}

describe("commercial policy invoice snapshot", () => {
  it("freezes the current version and normalized policy as integer-IRR metadata", () => {
    const value = storedPolicy({ version: 7, updatedBy: "admin-1" });
    const result = buildCommercialPolicyInvoiceSnapshot(value, "2026-11-29T10:00:00.000Z");
    const snapshot = JSON.parse(result.snapshot);

    expect(result.version).toBe(7);
    expect(snapshot.version).toBe(7);
    expect(snapshot.currency).toBe("IRR");
    expect(snapshot.displayCurrency).toBe("IRR");
    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.capturedAt).toBe("2026-11-29T10:00:00.000Z");
    expect(snapshot.policy.commission.passengerRateBps).toBe(1200);
    expect(snapshot.policy.tax.enabled).toBe(false);
  });

  it("refuses to snapshot a policy whose stored unit is not explicitly IRR", () => {
    expect(() => buildCommercialPolicyInvoiceSnapshot(storedPolicy({ currency: "TOMAN" }))).toThrow(/IRR/);
    expect(() => buildCommercialPolicyInvoiceSnapshot(storedPolicy({ displayCurrency: "TOMAN" }))).toThrow(/IRR/);
  });

  it("preserves the policy values that were active at invoice creation", () => {
    const original = buildCommercialPolicyInvoiceSnapshot(storedPolicy({ version: 3 }), "2026-11-29T10:00:00.000Z");
    const changed = buildCommercialPolicyInvoiceSnapshot(
      storedPolicy({
        version: 4,
        commission: { ...DEFAULT_COMMERCIAL_POLICY.commission, passengerRateBps: 1500 },
      }),
      "2026-11-30T10:00:00.000Z",
    );

    expect(JSON.parse(original.snapshot).policy.commission.passengerRateBps).toBe(1200);
    expect(JSON.parse(changed.snapshot).policy.commission.passengerRateBps).toBe(1500);
    expect(original.version).not.toBe(changed.version);
  });

  it("rejects malformed, incomplete or invalid policy records", () => {
    expect(() => buildCommercialPolicyInvoiceSnapshot("{")).toThrow();
    expect(() => buildCommercialPolicyInvoiceSnapshot(JSON.stringify({ current: {} }))).toThrow();
    expect(() => buildCommercialPolicyInvoiceSnapshot(storedPolicy({ version: 0 }))).toThrow();
    expect(() => buildCommercialPolicyInvoiceSnapshot(storedPolicy({
      commission: { ...DEFAULT_COMMERCIAL_POLICY.commission, passengerRateBps: 9000 },
    }))).toThrow();
  });
});
