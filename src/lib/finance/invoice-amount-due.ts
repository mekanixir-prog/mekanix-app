import type { PrismaClient } from "@prisma/client";
import { toSafeIntegerIrr } from "@/lib/money/provenance";

export type InvoiceAmountDueSnapshot = {
  invoiceId: string;
  billingCaseId: string;
  customerId: string;
  grossAmountIrr: number;
  verifiedInvoicePaymentsAppliedIrr: number;
  advanceApplicationsAppliedIrr: number;
  amountDueIrr: number;
  unappliedAdvanceIrr: number;
};

export type InvoiceAmountDueErrorCode =
  | "INVOICE_NOT_FOUND"
  | "INVOICE_BILLING_CASE_MISSING"
  | "INVOICE_IRR_PROVENANCE_REQUIRED"
  | "FINANCIAL_EVIDENCE_MISMATCH"
  | "IRR_AMOUNT_INVALID"
  | "INVOICE_ALREADY_OVERPAID";

export class InvoiceAmountDueError extends Error {
  constructor(public readonly code: InvoiceAmountDueErrorCode) {
    super(code);
    this.name = "InvoiceAmountDueError";
  }
}

const MAX_SAFE_IRR = BigInt(Number.MAX_SAFE_INTEGER);

function amount(value: unknown, positive = false): bigint {
  const parsed = toSafeIntegerIrr(value);
  if (parsed === null || (positive && parsed <= 0)) {
    throw new InvoiceAmountDueError("IRR_AMOUNT_INVALID");
  }
  return BigInt(parsed);
}

function sum(values: readonly unknown[]): bigint {
  let total = BigInt(0);
  for (const value of values) {
    total += amount(value, true);
    if (total > MAX_SAFE_IRR) throw new InvoiceAmountDueError("IRR_AMOUNT_INVALID");
  }
  return total;
}

function assertVerifiedReceipt(
  receipt: any,
  expected: {
    purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE";
    invoiceId: string | null;
    billingCaseId: string;
    customerId: string;
    payerUserId: string;
  },
): bigint {
  if (
    !receipt ||
    receipt.purpose !== expected.purpose ||
    receipt.invoiceId !== expected.invoiceId ||
    receipt.billingCaseId !== expected.billingCaseId ||
    receipt.customerId !== expected.customerId ||
    receipt.provider !== "ZARINPAL" ||
    receipt.currency !== "IRR" ||
    typeof receipt.provider !== "string" ||
    !receipt.provider.trim() ||
    typeof receipt.providerReceiptId !== "string" ||
    !receipt.providerReceiptId.trim() ||
    typeof receipt.verificationEvidenceHash !== "string" ||
    !/^sha256:[a-f0-9]{64}$/i.test(receipt.verificationEvidenceHash) ||
    !(receipt.verifiedAt instanceof Date) ||
    Number.isNaN(receipt.verifiedAt.getTime())
  ) {
    throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
  }

  // A receipt row alone is not proof of provider verification. Bind every
  // amount-due calculation to the exact server-verified payment attempt.
  const attempt = receipt.paymentAttempt;
  const receiptAmount = amount(receipt.amountIrr, true);
  if (
    !attempt ||
    receipt.paymentAttemptId !== attempt.id ||
    receipt.sourceEventKey !== "zarinpal:" + receipt.providerReceiptId ||
    attempt.status !== "VERIFIED" ||
    attempt.provider !== receipt.provider ||
    attempt.provider !== "ZARINPAL" ||
    attempt.payerUserId !== expected.payerUserId ||
    typeof attempt.orderId !== "string" ||
    !attempt.orderId.trim() ||
    attempt.purpose !== expected.purpose ||
    attempt.billingCaseId !== expected.billingCaseId ||
    attempt.invoiceId !== expected.invoiceId ||
    attempt.providerReferenceId !== receipt.providerReceiptId ||
    attempt.currency !== "IRR" ||
    attempt.financialUnitStatus !== "VERIFIED_IRR" ||
    amount(attempt.amountIrr, true) !== receiptAmount ||
    attempt.verificationEvidenceHash !== receipt.verificationEvidenceHash ||
    !(attempt.verifiedAt instanceof Date) ||
    Number.isNaN(attempt.verifiedAt.getTime()) ||
    attempt.verifiedAt.getTime() !== receipt.verifiedAt.getTime()
  ) {
    throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
  }
  return receiptAmount;
}

/**
 * Read-only invoice amount-due projection.
 *
 * Only provider-verified receipts and append-only application/refund evidence
 * reduce the amount due. Legacy Payment rows and Job.prepayPaid markers are
 * intentionally outside this calculation and must be reconciled separately.
 * No invoice status, wallet, settlement or journal is mutated here.
 */
export async function getInvoiceAmountDueSnapshot(
  db: Pick<PrismaClient, "invoice">,
  invoiceId: string,
): Promise<InvoiceAmountDueSnapshot> {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      billingCase: {
        include: {
          customer: { select: { userId: true } },
          customerAdvances: {
            include: {
              receipt: { include: { paymentAttempt: true } },
              applications: true,
              refunds: true,
            },
            orderBy: { createdAt: "asc" },
          },
        },
      },
      paymentReceipts: { include: { paymentAttempt: true } },
      invoicePaymentApplications: { include: { receipt: { include: { paymentAttempt: true } } } },
      advanceApplications: {
        include: {
          advance: {
            include: {
              receipt: { include: { paymentAttempt: true } },
              applications: true,
              refunds: true,
            },
          },
        },
      },
    },
  }) as any;

  if (!invoice) throw new InvoiceAmountDueError("INVOICE_NOT_FOUND");
  if (
    !invoice.billingCase ||
    invoice.billingCase.invoiceId !== invoice.id ||
    !invoice.billingCase.id ||
    !invoice.billingCase.customerId ||
    !invoice.billingCase.customer?.userId
  ) {
    throw new InvoiceAmountDueError("INVOICE_BILLING_CASE_MISSING");
  }
  if (invoice.currency !== "IRR" || invoice.financialUnitStatus !== "VERIFIED_IRR") {
    throw new InvoiceAmountDueError("INVOICE_IRR_PROVENANCE_REQUIRED");
  }

  const gross = amount(invoice.total, true);
  const billingCaseId = invoice.billingCase.id as string;
  const customerId = invoice.billingCase.customerId as string;
  const payerUserId = invoice.billingCase.customer.userId as string;

  const applicationsByReceipt = new Map<string, bigint>();
  let paymentApplicationsTotal = BigInt(0);
  for (const application of invoice.invoicePaymentApplications ?? []) {
    const receiptAmount = assertVerifiedReceipt(application.receipt, {
      purpose: "INVOICE_PAYMENT",
      invoiceId: invoice.id,
      billingCaseId,
      customerId,
      payerUserId,
    });
    const applied = amount(application.amountIrr, true);
    const previous = applicationsByReceipt.get(application.receiptId) ?? BigInt(0);
    const next = previous + applied;
    if (next > receiptAmount) throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    applicationsByReceipt.set(application.receiptId, next);
    paymentApplicationsTotal += applied;
    if (paymentApplicationsTotal > MAX_SAFE_IRR) throw new InvoiceAmountDueError("IRR_AMOUNT_INVALID");
  }

  // Every invoice-linked receipt must be fully represented by its application
  // evidence. A receipt without an application is not silently treated as cash.
  for (const receipt of invoice.paymentReceipts ?? []) {
    if (receipt.purpose !== "INVOICE_PAYMENT") {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
    const verifiedAmount = assertVerifiedReceipt(receipt, {
      purpose: "INVOICE_PAYMENT",
      invoiceId: invoice.id,
      billingCaseId,
      customerId,
      payerUserId,
    });
    if (applicationsByReceipt.get(receipt.id) !== verifiedAmount) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
  }
  if (applicationsByReceipt.size !== (invoice.paymentReceipts ?? []).length) {
    throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
  }

  let advanceApplicationsTotal = BigInt(0);
  const invoiceAdvanceSums = new Map<string, bigint>();
  const referencedAdvances = new Map<string, any>();
  for (const application of invoice.advanceApplications ?? []) {
    const advance = application.advance;
    if (
      !advance ||
      advance.billingCaseId !== billingCaseId ||
      advance.customerId !== customerId
    ) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
    assertVerifiedReceipt(advance.receipt, {
      purpose: "CUSTOMER_ADVANCE",
      invoiceId: null,
      billingCaseId,
      customerId,
      payerUserId,
    });
    if (application.invoiceId !== invoice.id) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
    const appliedAmount = amount(application.amountIrr, true);
    advanceApplicationsTotal += appliedAmount;
    invoiceAdvanceSums.set(application.advanceId, (invoiceAdvanceSums.get(application.advanceId) ?? BigInt(0)) + appliedAmount);
    referencedAdvances.set(application.advanceId, advance);
    if (advanceApplicationsTotal > MAX_SAFE_IRR) throw new InvoiceAmountDueError("IRR_AMOUNT_INVALID");
  }

  const caseAdvances = invoice.billingCase.customerAdvances ?? [];
  const caseAdvanceIds = new Set(caseAdvances.map((advance: any) => advance.id));
  if ([...referencedAdvances.keys()].some((advanceId) => !caseAdvanceIds.has(advanceId))) {
    throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
  }

  let unappliedAdvanceTotal = BigInt(0);
  for (const advance of caseAdvances) {
    const receiptAmount = assertVerifiedReceipt(advance.receipt, {
      purpose: "CUSTOMER_ADVANCE",
      invoiceId: null,
      billingCaseId,
      customerId,
      payerUserId,
    });
    if (advance.billingCaseId !== billingCaseId || advance.customerId !== customerId) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }

    const priorApplications = sum((advance.applications ?? []).map((row: any) => row.amountIrr));
    if (
      priorApplications !== (invoiceAdvanceSums.get(advance.id) ?? BigInt(0)) ||
      (advance.applications ?? []).some((row: any) => row.invoiceId !== invoice.id)
    ) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
    const confirmedRefunds = sum((advance.refunds ?? []).map((refund: any) => {
      if (
        refund.advanceId !== advance.id ||
        refund.provider !== "ZARINPAL" ||
        typeof refund.providerRefundId !== "string" ||
        !refund.providerRefundId.trim() ||
        typeof refund.idempotencyKey !== "string" ||
        !refund.idempotencyKey.trim() ||
        typeof refund.confirmationEvidenceHash !== "string" ||
        !/^sha256:[a-f0-9]{64}$/i.test(refund.confirmationEvidenceHash) ||
        !(refund.confirmedAt instanceof Date) ||
        Number.isNaN(refund.confirmedAt.getTime())
      ) {
        throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
      }
      return refund.amountIrr;
    }));
    if (priorApplications + confirmedRefunds > receiptAmount) {
      throw new InvoiceAmountDueError("FINANCIAL_EVIDENCE_MISMATCH");
    }
    unappliedAdvanceTotal += receiptAmount - priorApplications - confirmedRefunds;
    if (unappliedAdvanceTotal > MAX_SAFE_IRR) throw new InvoiceAmountDueError("IRR_AMOUNT_INVALID");
  }

  const consumed = paymentApplicationsTotal + advanceApplicationsTotal;
  if (consumed > gross) throw new InvoiceAmountDueError("INVOICE_ALREADY_OVERPAID");

  return {
    invoiceId: invoice.id,
    billingCaseId,
    customerId,
    grossAmountIrr: Number(gross),
    verifiedInvoicePaymentsAppliedIrr: Number(paymentApplicationsTotal),
    advanceApplicationsAppliedIrr: Number(advanceApplicationsTotal),
    amountDueIrr: Number(gross - consumed),
    unappliedAdvanceIrr: Number(unappliedAdvanceTotal),
  };
}
