import { describe, expect, it } from "vitest";
import { DEFAULT_COMMERCIAL_POLICY, validateCommercialPolicy } from "@/lib/commercial-policy";

function editable(): any {
  const candidate = structuredClone(DEFAULT_COMMERCIAL_POLICY) as any;
  delete candidate.schemaVersion;
  delete candidate.version;
  delete candidate.currency;
  delete candidate.displayCurrency;
  delete candidate.effectiveAt;
  delete candidate.updatedAt;
  delete candidate.updatedBy;
  return candidate;
}

describe("MEKANIX commercial policy", () => {
  it("provides separate passenger and heavy commission defaults while keeping execution disabled", () => {
    expect(DEFAULT_COMMERCIAL_POLICY.commission.passengerRateBps).toBe(1200);
    expect(DEFAULT_COMMERCIAL_POLICY.commission.heavyRateBps).toBe(1000);
    expect(DEFAULT_COMMERCIAL_POLICY.tax.defaultRateBps).toBe(1000);
    expect(DEFAULT_COMMERCIAL_POLICY.tax.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.commission.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.settlement.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.withdrawals.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.enabled).toBe(false);
  });

  it("accepts the complete baseline and allows editable commercial values", () => {
    const candidate = editable();
    candidate.commission.passengerRateBps = 1500;
    candidate.settlement.disputeWindowHours = 72;
    candidate.withdrawals.minimumIrr = 2_000_000;
    candidate.discounts.commissionBase = "BEFORE_DISCOUNT";
    expect(validateCommercialPolicy(candidate).discounts.commissionBase).toBe("BEFORE_DISCOUNT");
    expect(validateCommercialPolicy(candidate).commission.passengerRateBps).toBe(1500);
    expect(validateCommercialPolicy(candidate).settlement.disputeWindowHours).toBe(72);
  });

  it("rejects fractional, negative and out-of-range rates", () => {
    const candidate = editable();
    candidate.commission.heavyRateBps = 12.5;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.commission.heavyRateBps = -1;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.commission.heavyRateBps = 5001;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
  });

  it("rejects a service classified as both taxable and exempt", () => {
    const candidate = editable();
    candidate.tax.taxableServiceCodes = ["diagnostic"];
    candidate.tax.exemptServiceCodes = ["diagnostic"];
    expect(() => validateCommercialPolicy(candidate)).toThrow(/هم‌زمان/);
  });

  it("rejects a withdrawal maximum below its minimum", () => {
    const candidate = editable();
    candidate.withdrawals.minimumIrr = 2_000_000;
    candidate.withdrawals.maximumIrr = 1_000_000;
    expect(() => validateCommercialPolicy(candidate)).toThrow(/حداکثر/);
  });

  it("does not allow commission to include parts, taxes or third-party amounts", () => {
    const candidate = editable();
    candidate.commission.excludesParts = false;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
  });

  it("does not allow auto-renewal or weaker discount audit requirements", () => {
    const candidate = editable();
    candidate.vip.autoRenew = true;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.vip.autoRenew = false;
    candidate.discounts.requireAudit = false;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
  });
});
