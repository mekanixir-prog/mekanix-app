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
    expect(DEFAULT_COMMERCIAL_POLICY.commission.base).toBe("LABOR_AFTER_DISCOUNT");
    expect(DEFAULT_COMMERCIAL_POLICY.tax.defaultRateBps).toBe(1000);
    expect(DEFAULT_COMMERCIAL_POLICY.tax.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.commission.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.settlement.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.withdrawals.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.enabled).toBe(false);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.annualPassengerPriceIrr).toBe(18_000_000);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.annualHeavyPriceIrr).toBe(60_000_000);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.freePeriodicVisitsPerYear).toBe(4);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.coversVisitAndInspection).toBe(true);
    expect(DEFAULT_COMMERCIAL_POLICY.vip.excludesRepairsAndParts).toBe(true);
    expect(DEFAULT_COMMERCIAL_POLICY.displayCurrency).toBe("IRR");
  });

  it("rejects explicitly non-IRR policy metadata instead of relabeling it", () => {
    expect(() => validateCommercialPolicy({ ...editable(), currency: "TOMAN" })).toThrow();
    expect(() => validateCommercialPolicy({ ...editable(), displayCurrency: "TOMAN" })).toThrow();
  });

  it("accepts valid editable commercial values without changing the fixed settlement contract", () => {
    const candidate = editable();
    candidate.commission.passengerRateBps = 1500;
    candidate.settlement.disputeWindowHours = 72;
    candidate.withdrawals.minimumIrr = 2_000_000;
    candidate.discounts.maxManualDiscountBps = 1000;
    expect(validateCommercialPolicy(candidate).commission.passengerRateBps).toBe(1500);
    expect(validateCommercialPolicy(candidate).settlement.disputeWindowHours).toBe(72);
    expect(validateCommercialPolicy(candidate).withdrawals.minimumIrr).toBe(2_000_000);
    expect(validateCommercialPolicy(candidate).discounts.maxManualDiscountBps).toBe(1000);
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

  it("rejects a manual discount ceiling above the approved ten percent", () => {
    const candidate = editable();
    candidate.discounts.maxManualDiscountBps = 1001;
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

  it("keeps commission base, provider fee, VIP renewal/refund and discount audit rules locked", () => {
    const candidate = editable();
    candidate.commission.base = "LABOR_ONLY";
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.commission.base = "LABOR_AFTER_DISCOUNT";
    candidate.withdrawals.feeMode = "WAIVED";
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.withdrawals.feeMode = "ACTUAL_PROVIDER_FEE";
    candidate.vip.autoRenew = true;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.vip.autoRenew = false;
    candidate.vip.refundMode = "PRORATED_UNUSED_DAYS";
    expect(() => validateCommercialPolicy(candidate)).toThrow();
    candidate.vip.refundMode = "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS";
    candidate.discounts.requireAudit = false;
    expect(() => validateCommercialPolicy(candidate)).toThrow();
  });
});
