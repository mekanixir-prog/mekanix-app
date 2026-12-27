import { assertIrrInteger } from "@/lib/money/irr";

export type AdvanceApplicationInput = {
  /** Outstanding invoice amount after all earlier verified credits/payments. */
  invoiceAmountDueBefore: number;
  /** Verified customer-advance balance not yet applied or refunded. */
  advanceAvailableBefore: number;
};

export type AdvanceApplicationResult = {
  amountToApply: number;
  invoiceAmountDueAfter: number;
  advanceAvailableAfter: number;
  retainedCustomerCredit: number;
};

/**
 * Pure arithmetic for applying a verified customer advance to the same invoice.
 *
 * The caller must derive both inputs from trusted, persisted, VERIFIED_IRR
 * records. This helper does not verify receipts, persist applications, provide
 * concurrency control, or authorize a refund/carry-forward policy.
 */
export function calculateAdvanceApplication(
  input: AdvanceApplicationInput,
): AdvanceApplicationResult {
  assertIrrInteger(input.invoiceAmountDueBefore, "Invoice amount due");
  assertIrrInteger(input.advanceAvailableBefore, "Available customer advance");

  const amountToApply = Math.min(
    input.invoiceAmountDueBefore,
    input.advanceAvailableBefore,
  );
  const invoiceAmountDueAfter = input.invoiceAmountDueBefore - amountToApply;
  const advanceAvailableAfter = input.advanceAvailableBefore - amountToApply;

  return {
    amountToApply,
    invoiceAmountDueAfter,
    advanceAvailableAfter,
    retainedCustomerCredit:
      invoiceAmountDueAfter === 0 ? advanceAvailableAfter : 0,
  };
}
