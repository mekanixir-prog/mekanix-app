import { describe, expect, it, vi } from "vitest";
import {
  getInvoiceAmountDueSnapshot,
  InvoiceAmountDueError,
} from "@/lib/finance/invoice-amount-due";

const verifiedAt = new Date("2026-12-27T09:00:00.000Z");

function receipt(overrides: Record<string, unknown> = {}) {
  const value = {
    id: "receipt-1",
    paymentAttemptId: "attempt-" + String(overrides.id ?? "receipt-1"),
    purpose: "INVOICE_PAYMENT",
    invoiceId: "invoice-1",
    billingCaseId: "billing-case-1",
    customerId: "customer-1",
    provider: "ZARINPAL",
    providerReceiptId: "provider-ref-1",
    sourceEventKey: "zarinpal:" + String(overrides.providerReceiptId ?? "provider-ref-1"),
    amountIrr: BigInt(25000),
    currency: "IRR",
    verificationEvidenceHash: "sha256:" + "a".repeat(64),
    verifiedAt,
    ...overrides,
  };
  return {
    ...value,
    paymentAttempt: {
      id: "attempt-" + String(value.id),
      status: "VERIFIED",
      orderId: "order-" + String(value.id),
      payerUserId: "user-1",
      provider: value.provider,
      purpose: value.purpose,
      billingCaseId: value.billingCaseId,
      invoiceId: value.invoiceId,
      providerReferenceId: value.providerReceiptId,
      amountIrr: value.amountIrr,
      currency: value.currency,
      financialUnitStatus: "VERIFIED_IRR",
      verificationEvidenceHash: value.verificationEvidenceHash,
      verifiedAt,
    },
  };
}

function invoice(overrides: Record<string, unknown> = {}) {
  const paymentReceipt = receipt();
  const advanceReceipt = receipt({
    id: "advance-receipt-1",
    purpose: "CUSTOMER_ADVANCE",
    invoiceId: null,
    providerReceiptId: "advance-ref-1",
    amountIrr: BigInt(30000),
  });
  const advance = {
    id: "advance-1",
    billingCaseId: "billing-case-1",
    customerId: "customer-1",
    receipt: advanceReceipt,
    applications: [],
    refunds: [],
  };
  return {
    id: "invoice-1",
    total: "100000",
    currency: "IRR",
    financialUnitStatus: "VERIFIED_IRR",
    billingCase: {
      id: "billing-case-1",
      invoiceId: "invoice-1",
      customerId: "customer-1",
      customer: { userId: "user-1" },
      customerAdvances: [advance],
    },
    paymentReceipts: [paymentReceipt],
    invoicePaymentApplications: [{
      id: "payment-application-1",
      receiptId: paymentReceipt.id,
      amountIrr: BigInt(25000),
      receipt: paymentReceipt,
    }],
    advanceApplications: [],
    ...overrides,
  };
}

function dbWith(value: unknown) {
  return {
    invoice: {
      findUnique: vi.fn().mockResolvedValue(value),
    },
  };
}

describe("getInvoiceAmountDueSnapshot", () => {
  it("subtracts only provider-verified invoice payment applications", async () => {
    const db = dbWith(invoice({
      billingCase: {
        ...invoice().billingCase,
        customerAdvances: [],
      },
    }));

    await expect(getInvoiceAmountDueSnapshot(db as never, "invoice-1")).resolves.toMatchObject({
      grossAmountIrr: 100_000,
      verifiedInvoicePaymentsAppliedIrr: 25_000,
      advanceApplicationsAppliedIrr: 0,
      amountDueIrr: 75_000,
      unappliedAdvanceIrr: 0,
    });
  });

  it("subtracts same-BillingCase advance applications and keeps unused advance as liability", async () => {
    const source = invoice() as any;
    const advance = source.billingCase.customerAdvances[0];
    advance.applications = [{
      id: "advance-application-1",
      advanceId: advance.id,
      invoiceId: "invoice-1",
      amountIrr: BigInt(20000),
    }];
    source.advanceApplications = [{
      id: "advance-application-1",
      advanceId: advance.id,
      invoiceId: "invoice-1",
      amountIrr: BigInt(20000),
      advance,
    }];

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1")).resolves.toMatchObject({
      grossAmountIrr: 100_000,
      verifiedInvoicePaymentsAppliedIrr: 25_000,
      advanceApplicationsAppliedIrr: 20_000,
      amountDueIrr: 55_000,
      unappliedAdvanceIrr: 10_000,
    });
  });

  it("reports an unapplied verified advance without treating it as invoice payment", async () => {
    const source = invoice() as any;
    source.invoicePaymentApplications = [];
    source.paymentReceipts = [];

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1")).resolves.toMatchObject({
      amountDueIrr: 100_000,
      unappliedAdvanceIrr: 30_000,
    });
  });

  it("subtracts only provider-confirmed advance refunds with immutable evidence", async () => {
    const source = invoice() as any;
    source.invoicePaymentApplications = [];
    source.paymentReceipts = [];
    source.billingCase.customerAdvances[0].refunds = [{
      id: "advance-refund-1",
      advanceId: "advance-1",
      amountIrr: BigInt(5000),
      provider: "ZARINPAL",
      providerRefundId: "refund-provider-1",
      idempotencyKey: "refund-idempotency-1",
      confirmationEvidenceHash: "sha256:" + "b".repeat(64),
      confirmedAt: verifiedAt,
    }];

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1")).resolves.toMatchObject({
      amountDueIrr: 100_000,
      unappliedAdvanceIrr: 25_000,
    });
  });

  it("rejects an advance refund without provider confirmation evidence", async () => {
    const source = invoice() as any;
    source.invoicePaymentApplications = [];
    source.paymentReceipts = [];
    source.billingCase.customerAdvances[0].refunds = [{
      id: "advance-refund-invalid",
      advanceId: "advance-1",
      amountIrr: BigInt(5000),
      provider: "ZARINPAL",
      providerRefundId: "",
      idempotencyKey: "refund-idempotency-invalid",
      confirmationEvidenceHash: "sha256:" + "b".repeat(64),
      confirmedAt: verifiedAt,
    }];

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects an advance owned by another BillingCase", async () => {
    const source = invoice() as any;
    source.billingCase.customerAdvances[0].billingCaseId = "billing-case-other";

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects receipt evidence without a matching server-verified payment attempt", async () => {
    const source = invoice() as any;
    source.paymentReceipts[0].paymentAttempt = null;
    source.invoicePaymentApplications[0].receipt.paymentAttempt = null;

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects a verified attempt paid by a user other than the BillingCase owner", async () => {
    const source = invoice() as any;
    source.paymentReceipts[0].paymentAttempt.payerUserId = "other-user";
    source.invoicePaymentApplications[0].receipt.paymentAttempt.payerUserId = "other-user";

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects a receipt whose immutable source key or attempt link differs", async () => {
    const source = invoice() as any;
    source.paymentReceipts[0].sourceEventKey = "zarinpal:other-reference";
    source.invoicePaymentApplications[0].receipt.sourceEventKey = "zarinpal:other-reference";

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects a payment attempt whose provider reference or amount differs from the receipt", async () => {
    const source = invoice() as any;
    source.paymentReceipts[0].paymentAttempt.providerReferenceId = "different-provider-ref";
    source.invoicePaymentApplications[0].receipt.paymentAttempt.providerReferenceId = "different-provider-ref";

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects a receipt not fully represented by invoice application evidence", async () => {
    const source = invoice() as any;
    source.invoicePaymentApplications[0].amountIrr = BigInt(20000);

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects invoice payment evidence attached to a different invoice", async () => {
    const source = invoice() as any;
    source.paymentReceipts[0].invoiceId = "invoice-other";

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "FINANCIAL_EVIDENCE_MISMATCH" });
  });

  it("rejects a legacy or unverified invoice instead of calculating from its currency label", async () => {
    const source = invoice({ financialUnitStatus: "UNVERIFIED" });

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "INVOICE_IRR_PROVENANCE_REQUIRED" });
  });

  it("rejects overpaid invoices rather than returning a negative amount due", async () => {
    const source = invoice() as any;
    source.invoicePaymentApplications[0].amountIrr = BigInt(100001);
    source.paymentReceipts[0].amountIrr = BigInt(100001);
    source.paymentReceipts[0].paymentAttempt.amountIrr = BigInt(100001);

    await expect(getInvoiceAmountDueSnapshot(dbWith(source) as never, "invoice-1"))
      .rejects.toMatchObject({ code: "INVOICE_ALREADY_OVERPAID" });
  });

  it("returns a typed not-found error", async () => {
    await expect(getInvoiceAmountDueSnapshot(dbWith(null) as never, "missing"))
      .rejects.toBeInstanceOf(InvoiceAmountDueError);
  });
});
