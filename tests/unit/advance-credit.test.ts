import { describe, expect, it } from "vitest";
import { calculateAdvanceApplication } from "@/lib/advance-credit";

describe("calculateAdvanceApplication", () => {
  it("applies a partial advance and leaves the remaining invoice due", () => {
    expect(calculateAdvanceApplication({
      invoiceAmountDueBefore: 900,
      advanceAvailableBefore: 250,
    })).toEqual({
      amountToApply: 250,
      invoiceAmountDueAfter: 650,
      advanceAvailableAfter: 0,
      retainedCustomerCredit: 0,
    });
  });

  it("settles the invoice exactly when advance equals the amount due", () => {
    expect(calculateAdvanceApplication({
      invoiceAmountDueBefore: 900,
      advanceAvailableBefore: 900,
    })).toEqual({
      amountToApply: 900,
      invoiceAmountDueAfter: 0,
      advanceAvailableAfter: 0,
      retainedCustomerCredit: 0,
    });
  });

  it("retains excess advance as customer credit instead of allocating it", () => {
    expect(calculateAdvanceApplication({
      invoiceAmountDueBefore: 700,
      advanceAvailableBefore: 1_000,
    })).toEqual({
      amountToApply: 700,
      invoiceAmountDueAfter: 0,
      advanceAvailableAfter: 300,
      retainedCustomerCredit: 300,
    });
  });

  it("does not apply anything when the invoice is already fully covered", () => {
    expect(calculateAdvanceApplication({
      invoiceAmountDueBefore: 0,
      advanceAvailableBefore: 400,
    })).toEqual({
      amountToApply: 0,
      invoiceAmountDueAfter: 0,
      advanceAvailableAfter: 400,
      retainedCustomerCredit: 400,
    });
  });

  it("returns zero amounts when no advance is available", () => {
    expect(calculateAdvanceApplication({
      invoiceAmountDueBefore: 500,
      advanceAvailableBefore: 0,
    })).toEqual({
      amountToApply: 0,
      invoiceAmountDueAfter: 500,
      advanceAvailableAfter: 0,
      retainedCustomerCredit: 0,
    });
  });

  it.each([
    { invoiceAmountDueBefore: -1, advanceAvailableBefore: 10 },
    { invoiceAmountDueBefore: 10, advanceAvailableBefore: -1 },
    { invoiceAmountDueBefore: 1.5, advanceAvailableBefore: 10 },
    { invoiceAmountDueBefore: 10, advanceAvailableBefore: 1.5 },
    { invoiceAmountDueBefore: Number.MAX_SAFE_INTEGER + 1, advanceAvailableBefore: 0 },
    { invoiceAmountDueBefore: 0, advanceAvailableBefore: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid or unsafe IRR inputs: %o", (input) => {
    expect(() => calculateAdvanceApplication(input)).toThrow();
  });
});
