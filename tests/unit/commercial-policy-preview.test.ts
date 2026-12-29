import { describe, expect, it } from "vitest";
import { DEFAULT_COMMERCIAL_POLICY } from "@/lib/commercial-policy";
import { calculateCommercialPolicyPreview } from "@/lib/commercial-policy-preview";

function policy(overrides: Record<string, unknown> = {}) {
  return {
    ...structuredClone(DEFAULT_COMMERCIAL_POLICY),
    ...overrides,
  };
}

const input = {
  assetClass: "passenger" as const,
  serviceCode: "diagnostic",
  laborIrr: 100_000,
  emergencySurchargeIrr: 20_000,
  laborDiscountIrr: 10_000,
  taxableServiceBaseIrr: 80_000,
};

describe("commercial policy calculation preview", () => {
  it("is always preview-only and reports policy-disabled amounts without executing them", () => {
    const result = calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, input);
    expect(result.mode).toBe("PREVIEW_ONLY");
    expect(result.executable).toBe(false);
    expect(result.commission.policyEnabled).toBe(false);
    expect(result.commission.previewAmountIrr).toBe(13_200);
    expect(result.tax.policyEnabled).toBe(false);
    expect(result.tax.classification).toBe("UNCLASSIFIED");
    expect(result.tax.previewAmountIrr).toBe(0);
  });

  it("uses separate passenger and heavy rates and only the eligible labor base", () => {
    const enabled = policy({
      commission: { ...DEFAULT_COMMERCIAL_POLICY.commission, enabled: true },
      discounts: { ...DEFAULT_COMMERCIAL_POLICY.discounts, commissionBase: "AFTER_DISCOUNT" },
    });
    const passenger = calculateCommercialPolicyPreview(enabled, input);
    const heavy = calculateCommercialPolicyPreview(enabled, { ...input, assetClass: "heavy" });

    expect(passenger.commission.rateBps).toBe(1200);
    expect(passenger.commission.baseIrr).toBe(110_000);
    expect(passenger.commission.previewAmountIrr).toBe(13_200);
    expect(heavy.commission.rateBps).toBe(1000);
    expect(heavy.commission.previewAmountIrr).toBe(11_000);
  });

  it("keeps the fixed after-discount labor base and can exclude emergency surcharge", () => {
    const configured = policy({
      commission: {
        ...DEFAULT_COMMERCIAL_POLICY.commission,
        includesEmergencySurcharge: false,
      },
    });
    const result = calculateCommercialPolicyPreview(configured, input);
    expect(result.commission.baseIrr).toBe(90_000);
    expect(result.commission.previewAmountIrr).toBe(10_800);
  });

  it("rejects a preview discount above the policy's ten-percent ceiling", () => {
    expect(() => calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, {
      ...input,
      laborDiscountIrr: 10_001,
    })).toThrow(/discount ceiling/);
  });

  it("rejects attempts to switch commission to a pre-discount base", () => {
    const invalid = policy({
      discounts: { ...DEFAULT_COMMERCIAL_POLICY.discounts, commissionBase: "BEFORE_DISCOUNT" },
    });
    expect(() => calculateCommercialPolicyPreview(invalid, input)).toThrow();
  });

  it("calculates tax only for explicitly taxable service codes and reports exempt/unclassified separately", () => {
    const configured = policy({
      tax: {
        ...DEFAULT_COMMERCIAL_POLICY.tax,
        enabled: true,
        taxableServiceCodes: ["diagnostic"],
        exemptServiceCodes: ["brakes"],
      },
    });
    const taxable = calculateCommercialPolicyPreview(configured, input);
    const exempt = calculateCommercialPolicyPreview(configured, { ...input, serviceCode: "brakes" });
    const unclassified = calculateCommercialPolicyPreview(configured, { ...input, serviceCode: "hydraulic" });

    expect(taxable.tax.classification).toBe("TAXABLE");
    expect(taxable.tax.taxableBaseIrr).toBe(80_000);
    expect(taxable.tax.previewAmountIrr).toBe(8_000);
    expect(exempt.tax.classification).toBe("EXEMPT");
    expect(exempt.tax.previewAmountIrr).toBe(0);
    expect(unclassified.tax.classification).toBe("UNCLASSIFIED");
    expect(unclassified.tax.previewAmountIrr).toBe(0);
  });

  it("uses integer half-up rounding for basis-point calculations", () => {
    const configured = policy({
      commission: { ...DEFAULT_COMMERCIAL_POLICY.commission, passengerRateBps: 5000 },
    });
    const result = calculateCommercialPolicyPreview(configured, {
      ...input,
      laborIrr: 1,
      emergencySurchargeIrr: 0,
      laborDiscountIrr: 0,
    });
    expect(result.commission.previewAmountIrr).toBe(1);
  });

  it("rejects an invalid policy version before returning provenance", () => {
    const invalidVersion = {
      ...structuredClone(DEFAULT_COMMERCIAL_POLICY),
      version: 0,
    };
    expect(() => calculateCommercialPolicyPreview(invalidVersion, input)).toThrow(/policy.version/);
  });

  it("rejects fractional, negative and inconsistent monetary inputs", () => {
    expect(() => calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, { ...input, laborIrr: 1.5 })).toThrow();
    expect(() => calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, { ...input, assetClass: "unknown" as "passenger" })).toThrow();
    expect(() => calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, { ...input, taxableServiceBaseIrr: -1 })).toThrow();
    expect(() => calculateCommercialPolicyPreview(DEFAULT_COMMERCIAL_POLICY, { ...input, laborDiscountIrr: 100_001 })).toThrow();
  });
});
