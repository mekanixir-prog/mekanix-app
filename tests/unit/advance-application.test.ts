import { describe, expect, it } from "vitest";
import {
  AdvanceApplicationCalculationError,
  calculateAdvanceApplicationV2,
} from "@/lib/finance/advance-application";

const base = {
  advanceBillingCaseId: "billing-case-001",
  invoiceBillingCaseId: "billing-case-001",
  invoiceGrossAmountIrr: "100000",
  invoiceVerifiedPaymentsAppliedIrr: [],
  invoiceAdvanceApplicationsAppliedIrr: [],
  advanceReceiptAmountIrr: "30000",
  advancePriorApplicationsIrr: [],
  advanceConfirmedRefundsIrr: [],
};

describe("calculateAdvanceApplicationV2", () => {
  it("rejects applying an advance to a different invoice", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      invoiceBillingCaseId: "billing-case-002",
    })).toThrowError(
      expect.objectContaining({ code: "ADVANCE_BILLING_CASE_MISMATCH" }),
    );
  });

  it("applies a verified advance against the same invoice and reduces remaining payable", () => {
    expect(calculateAdvanceApplicationV2(base)).toMatchObject({
      invoiceGrossAmountIrr: "100000",
      invoiceAmountDueBeforeIrr: "100000",
      advanceAvailableBeforeIrr: "30000",
      maximumApplicableIrr: "30000",
      amountToApplyIrr: "30000",
      invoiceAmountDueAfterIrr: "70000",
      advanceAvailableAfterIrr: "0",
      excessCustomerCreditIrr: "0",
    });
  });

  it("supports partial applications without treating the unused balance as revenue", () => {
    expect(calculateAdvanceApplicationV2({
      ...base,
      requestedApplicationIrr: "10000",
    })).toMatchObject({
      amountToApplyIrr: "10000",
      invoiceAmountDueAfterIrr: "90000",
      advanceAvailableAfterIrr: "20000",
      excessCustomerCreditIrr: "0",
    });
  });

  it("keeps the excess as customer credit when the advance exceeds the remaining invoice due", () => {
    expect(calculateAdvanceApplicationV2({
      ...base,
      invoiceGrossAmountIrr: "20000",
      advanceReceiptAmountIrr: "30000",
    })).toMatchObject({
      amountToApplyIrr: "20000",
      invoiceAmountDueAfterIrr: "0",
      advanceAvailableAfterIrr: "10000",
      excessCustomerCreditIrr: "10000",
    });
  });

  it("subtracts confirmed payments, prior advance applications and confirmed refunds exactly once", () => {
    expect(calculateAdvanceApplicationV2({
      ...base,
      invoiceVerifiedPaymentsAppliedIrr: ["25000"],
      invoiceAdvanceApplicationsAppliedIrr: ["10000"],
      advanceReceiptAmountIrr: "50000",
      advancePriorApplicationsIrr: ["10000"],
      advanceConfirmedRefundsIrr: ["5000"],
    })).toMatchObject({
      invoiceAmountDueBeforeIrr: "65000",
      advanceAvailableBeforeIrr: "35000",
      amountToApplyIrr: "35000",
      invoiceAmountDueAfterIrr: "30000",
      advanceAvailableAfterIrr: "0",
    });
  });

  it("does not count a pending refund because only confirmed refunds are supplied", () => {
    expect(calculateAdvanceApplicationV2({
      ...base,
      advanceReceiptAmountIrr: "30000",
      advanceConfirmedRefundsIrr: [],
    }).advanceAvailableBeforeIrr).toBe("30000");
  });

  it("rejects applying more than the remaining due or available advance", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      requestedApplicationIrr: "30001",
    })).toThrowError(
      expect.objectContaining({ code: "APPLICATION_EXCEEDS_ALLOWED_AMOUNT" }),
    );
  });

  it("rejects application and refund totals that exceed the original receipt", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      advancePriorApplicationsIrr: ["20000"],
      advanceConfirmedRefundsIrr: ["15000"],
    })).toThrowError(
      expect.objectContaining({ code: "ADVANCE_CONSUMPTION_EXCEEDS_RECEIPT" }),
    );
  });

  it("rejects prior applications that are not reflected on the same invoice", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      advancePriorApplicationsIrr: ["10000"],
      invoiceAdvanceApplicationsAppliedIrr: [],
    })).toThrowError(
      expect.objectContaining({ code: "ADVANCE_APPLICATION_INVOICE_MISMATCH" }),
    );
  });

  it("rejects already-overpaid invoices", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      invoiceVerifiedPaymentsAppliedIrr: ["70000"],
      invoiceAdvanceApplicationsAppliedIrr: ["40000"],
    })).toThrowError(
      expect.objectContaining({ code: "INVOICE_ALREADY_OVERPAID" }),
    );
  });

  it.each(["01", "+1", "1.0", "1e3", "-1", " 12", ""])(
    "rejects non-canonical IRR amount %s",
    (value) => {
      expect(() => calculateAdvanceApplicationV2({
        ...base,
        requestedApplicationIrr: value,
      })).toThrowError(
        expect.objectContaining({ code: "INVALID_IRR_AMOUNT" }),
      );
    },
  );

  it("rejects values above the safe-integer business bound", () => {
    expect(() => calculateAdvanceApplicationV2({
      ...base,
      advanceReceiptAmountIrr: "9007199254740992",
    })).toThrowError(
      expect.objectContaining({ code: "IRR_AMOUNT_OUT_OF_RANGE" }),
    );
  });
});
