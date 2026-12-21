/**
 * Pure, persistence-neutral integer-IRR advance application calculation.
 *
 * Inputs must be derived by a trusted application service from verified,
 * immutable receipt/application/refund evidence. This module does not verify a
 * provider receipt, persist an application, reserve a balance, or provide
 * concurrency control. Those guarantees belong to the future transactional
 * persistence service.
 */

const MAX_SAFE_IRR = BigInt(Number.MAX_SAFE_INTEGER);
const CANONICAL_NON_NEGATIVE_IRR = /^(0|[1-9][0-9]*)$/;
const CANONICAL_POSITIVE_IRR = /^[1-9][0-9]*$/;

export type AdvanceApplicationCalculationInput = {
  /** Stable Job-level billing identity that owns the advance. */
  advanceBillingCaseId: string;
  /** Billing identity of the target invoice snapshot. */
  invoiceBillingCaseId: string;
  /** Final gross amount on the immutable invoice snapshot. */
  invoiceGrossAmountIrr: string;
  /** Confirmed non-advance receipts already applied to this invoice. */
  invoiceVerifiedPaymentsAppliedIrr: readonly string[];
  /** Active advance applications already applied to this invoice (all advances). */
  invoiceAdvanceApplicationsAppliedIrr: readonly string[];
  /** Original amount of this advance, rooted in one provider-verified receipt. */
  advanceReceiptAmountIrr: string;
  /** Active prior applications from this exact advance. */
  advancePriorApplicationsIrr: readonly string[];
  /** Provider-confirmed refunds from this exact advance; pending attempts excluded. */
  advanceConfirmedRefundsIrr: readonly string[];
  /** Optional partial application. Omit to calculate the maximum safe application. */
  requestedApplicationIrr?: string;
};

export type AdvanceApplicationCalculation = {
  invoiceGrossAmountIrr: string;
  invoiceAmountDueBeforeIrr: string;
  advanceAvailableBeforeIrr: string;
  maximumApplicableIrr: string;
  amountToApplyIrr: string;
  invoiceAmountDueAfterIrr: string;
  advanceAvailableAfterIrr: string;
  excessCustomerCreditIrr: string;
};

export type AdvanceApplicationCalculationErrorCode =
  | "INVALID_IRR_AMOUNT"
  | "IRR_AMOUNT_OUT_OF_RANGE"
  | "INVOICE_ALREADY_OVERPAID"
  | "ADVANCE_CONSUMPTION_EXCEEDS_RECEIPT"
  | "ADVANCE_BILLING_CASE_MISMATCH"
  | "ADVANCE_APPLICATION_INVOICE_MISMATCH"
  | "APPLICATION_EXCEEDS_ALLOWED_AMOUNT";

export class AdvanceApplicationCalculationError extends Error {
  constructor(public readonly code: AdvanceApplicationCalculationErrorCode) {
    super(code);
    this.name = "AdvanceApplicationCalculationError";
  }
}

function parseAmount(value: string, allowZero = true): bigint {
  const pattern = allowZero ? CANONICAL_NON_NEGATIVE_IRR : CANONICAL_POSITIVE_IRR;
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new AdvanceApplicationCalculationError("INVALID_IRR_AMOUNT");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_SAFE_IRR) {
    throw new AdvanceApplicationCalculationError("IRR_AMOUNT_OUT_OF_RANGE");
  }
  return parsed;
}

function sumAmounts(values: readonly string[]): bigint {
  let total = BigInt(0);
  for (const value of values) {
    total += parseAmount(value);
    if (total > MAX_SAFE_IRR) {
      throw new AdvanceApplicationCalculationError("IRR_AMOUNT_OUT_OF_RANGE");
    }
  }
  return total;
}

/**
 * Calculates the maximum (or a requested partial) application without
 * consuming more than either the advance's verified available balance or
 * the invoice snapshot's remaining due.
 *
 * Excess advance is returned as customer credit only after the invoice is
 * fully covered. Any still-unapplied amount remains a customer liability.
 */
export function calculateAdvanceApplicationV2(
  input: AdvanceApplicationCalculationInput,
): AdvanceApplicationCalculation {
  if (
    typeof input.advanceBillingCaseId !== "string" || !input.advanceBillingCaseId.trim() ||
    typeof input.invoiceBillingCaseId !== "string" || !input.invoiceBillingCaseId.trim() ||
    input.advanceBillingCaseId !== input.invoiceBillingCaseId
  ) {
    throw new AdvanceApplicationCalculationError("ADVANCE_BILLING_CASE_MISMATCH");
  }
  const invoiceGross = parseAmount(input.invoiceGrossAmountIrr, false);
  const receiptAmount = parseAmount(input.advanceReceiptAmountIrr, false);
  const invoicePayments = sumAmounts(input.invoiceVerifiedPaymentsAppliedIrr);
  const invoiceAdvances = sumAmounts(input.invoiceAdvanceApplicationsAppliedIrr);
  const advancePriorApplications = sumAmounts(input.advancePriorApplicationsIrr);
  const advanceConfirmedRefunds = sumAmounts(input.advanceConfirmedRefundsIrr);

  if (advancePriorApplications + advanceConfirmedRefunds > receiptAmount) {
    throw new AdvanceApplicationCalculationError("ADVANCE_CONSUMPTION_EXCEEDS_RECEIPT");
  }
  // An advance is bound to the same invoice: its active applications must be
  // included in that invoice snapshot’s aggregate advance applications.
  if (advancePriorApplications > invoiceAdvances) {
    throw new AdvanceApplicationCalculationError("ADVANCE_APPLICATION_INVOICE_MISMATCH");
  }
  if (invoicePayments + invoiceAdvances > invoiceGross) {
    throw new AdvanceApplicationCalculationError("INVOICE_ALREADY_OVERPAID");
  }

  const invoiceDueBefore = invoiceGross - invoicePayments - invoiceAdvances;
  const advanceAvailableBefore = receiptAmount - advancePriorApplications - advanceConfirmedRefunds;
  const maximumApplicable = invoiceDueBefore < advanceAvailableBefore
    ? invoiceDueBefore
    : advanceAvailableBefore;

  const requested = input.requestedApplicationIrr === undefined
    ? maximumApplicable
    : parseAmount(input.requestedApplicationIrr, false);

  if (requested > maximumApplicable) {
    throw new AdvanceApplicationCalculationError("APPLICATION_EXCEEDS_ALLOWED_AMOUNT");
  }

  const invoiceDueAfter = invoiceDueBefore - requested;
  const advanceAvailableAfter = advanceAvailableBefore - requested;

  return {
    invoiceGrossAmountIrr: invoiceGross.toString(),
    invoiceAmountDueBeforeIrr: invoiceDueBefore.toString(),
    advanceAvailableBeforeIrr: advanceAvailableBefore.toString(),
    maximumApplicableIrr: maximumApplicable.toString(),
    amountToApplyIrr: requested.toString(),
    invoiceAmountDueAfterIrr: invoiceDueAfter.toString(),
    advanceAvailableAfterIrr: advanceAvailableAfter.toString(),
    excessCustomerCreditIrr: invoiceDueAfter === BigInt(0)
      ? advanceAvailableAfter.toString()
      : "0",
  };
}
