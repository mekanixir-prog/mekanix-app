import { validateCommercialPolicy, type CommercialPolicy } from "@/lib/commercial-policy";

export type CommercialPolicyPreviewInput = {
  assetClass: "passenger" | "heavy";
  serviceCode: string;
  /** All monetary values are non-negative integer IRR. */
  laborIrr: number;
  /** Emergency surcharge is a separate line and is included only by policy choice. */
  emergencySurchargeIrr: number;
  /** Discount explicitly allocated to labor; never silently spread across other lines. */
  laborDiscountIrr: number;
  /** Taxable service-line base supplied by an independently approved tax classifier. */
  taxableServiceBaseIrr: number;
};

export type CommercialPolicyPreview = {
  mode: "PREVIEW_ONLY";
  executable: false;
  policyVersion: number;
  currency: "IRR";
  commission: {
    policyEnabled: boolean;
    rateBps: number;
    baseIrr: number;
    previewAmountIrr: number;
  };
  tax: {
    policyEnabled: boolean;
    classification: "TAXABLE" | "EXEMPT" | "UNCLASSIFIED";
    rateBps: number;
    taxableBaseIrr: number;
    previewAmountIrr: number;
  };
};

function assertIrr(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(name + " must be a non-negative safe integer IRR amount");
  }
}

/** Integer-only, half-up basis-point calculation; never uses floating-point money math. */
function percentageIrr(baseIrr: number, rateBps: number): number {
  const numerator = BigInt(baseIrr) * BigInt(rateBps);
  const rounded = (numerator + BigInt(5_000)) / BigInt(10_000);
  const result = Number(rounded);
  if (!Number.isSafeInteger(result)) throw new RangeError("Calculated IRR amount exceeds the safe integer range");
  return result;
}

/**
 * Produces an informational commercial-policy preview only.
 *
 * It does not change invoice totals, classify tax law, persist a ledger entry,
 * create a payment, or initiate settlement. The caller must provide a
 * legally-reviewed taxable service-line base; parts, dispatch, inspection,
 * tax and third-party amounts are never included in the commission base.
 */
export function calculateCommercialPolicyPreview(
  policyInput: CommercialPolicy,
  input: CommercialPolicyPreviewInput,
): CommercialPolicyPreview {
  const validatedPolicy = validateCommercialPolicy(policyInput);
  if (!Number.isSafeInteger(policyInput.version) || policyInput.version < 1) {
    throw new TypeError("policy.version must be a positive safe integer");
  }
  const policy = {
    ...policyInput,
    ...validatedPolicy,
  } as CommercialPolicy;

  if (input.assetClass !== "passenger" && input.assetClass !== "heavy") {
    throw new TypeError("assetClass must be passenger or heavy");
  }
  assertIrr(input.laborIrr, "laborIrr");
  assertIrr(input.emergencySurchargeIrr, "emergencySurchargeIrr");
  assertIrr(input.laborDiscountIrr, "laborDiscountIrr");
  assertIrr(input.taxableServiceBaseIrr, "taxableServiceBaseIrr");
  if (input.laborDiscountIrr > input.laborIrr) {
    throw new RangeError("laborDiscountIrr cannot exceed laborIrr");
  }
  const maximumLaborDiscountIrr = Number(
    (BigInt(input.laborIrr) * BigInt(policy.discounts.maxManualDiscountBps)) / BigInt(10_000),
  );
  if (input.laborDiscountIrr > maximumLaborDiscountIrr) {
    throw new RangeError("laborDiscountIrr exceeds the configured manual discount ceiling");
  }
  if (typeof input.serviceCode !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(input.serviceCode)) {
    throw new TypeError("serviceCode must be a valid service-code identifier");
  }

  const commissionRateBps = input.assetClass === "heavy"
    ? policy.commission.heavyRateBps
    : policy.commission.passengerRateBps;
  const emergencyIncluded = policy.commission.includesEmergencySurcharge;
  // The validated policy contract fixes commission to eligible labor after discount.
  const laborAfterDiscount = input.laborIrr - input.laborDiscountIrr;
  const commissionBaseIrr = laborAfterDiscount +
    (emergencyIncluded ? input.emergencySurchargeIrr : 0);
  assertIrr(commissionBaseIrr, "commissionBaseIrr");

  const isTaxable = policy.tax.taxableServiceCodes.includes(input.serviceCode);
  const isExempt = policy.tax.exemptServiceCodes.includes(input.serviceCode);
  const taxClassification = isTaxable ? "TAXABLE" : isExempt ? "EXEMPT" : "UNCLASSIFIED";
  const taxRateBps = isTaxable && !isExempt ? policy.tax.defaultRateBps : 0;

  return {
    mode: "PREVIEW_ONLY",
    executable: false,
    policyVersion: policy.version,
    currency: "IRR",
    commission: {
      policyEnabled: policy.commission.enabled,
      rateBps: commissionRateBps,
      baseIrr: commissionBaseIrr,
      previewAmountIrr: percentageIrr(commissionBaseIrr, commissionRateBps),
    },
    tax: {
      policyEnabled: policy.tax.enabled,
      classification: taxClassification,
      rateBps: taxRateBps,
      taxableBaseIrr: isTaxable && !isExempt ? input.taxableServiceBaseIrr : 0,
      previewAmountIrr: isTaxable && !isExempt
        ? percentageIrr(input.taxableServiceBaseIrr, policy.tax.defaultRateBps)
        : 0,
    },
  };
}
