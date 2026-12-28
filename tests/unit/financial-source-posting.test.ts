import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PostingEnvelopeV2Adapter } from "@/lib/finance/posting-envelope-v2-service";

const amountDueMock = vi.hoisted(() => ({ getInvoiceAmountDueSnapshot: vi.fn() }));
vi.mock("@/lib/finance/invoice-amount-due", () => amountDueMock);

import {
  postCustomerAdvanceApplicationToLedger,
  postVerifiedZarinpalReceiptToLedger,
} from "@/lib/finance/financial-source-posting";

function makeReceipt(purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE") {
  const receiptId = "receipt-" + purpose.toLowerCase();
  const amountIrr = BigInt(250000);
  const billingCaseId = "billing-case-1";
  const customerId = "customer-1";
  const invoiceId = purpose === "INVOICE_PAYMENT" ? "invoice-1" : null;
  const providerReceiptId = "provider-ref-" + purpose.toLowerCase();
  const receipt = {
    id: receiptId,
    customerId,
    billingCaseId,
    invoiceId,
    purpose,
    provider: "ZARINPAL",
    providerReceiptId,
    sourceEventKey: "zarinpal:" + providerReceiptId,
    amountIrr,
    currency: "IRR",
    verificationEvidenceHash: "sha256:" + "a".repeat(64),
    verifiedAt: new Date("2026-12-28T05:00:00.000Z"),
    paymentAttempt: {
      id: "attempt-" + purpose.toLowerCase(),
      status: "VERIFIED",
      provider: "ZARINPAL",
      purpose,
      billingCaseId,
      providerReferenceId: providerReceiptId,
      amountIrr,
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      verificationEvidenceHash: "sha256:" + "a".repeat(64),
    },
    billingCase: { id: billingCaseId, customerId, invoiceId },
    customerAdvance: purpose === "CUSTOMER_ADVANCE"
      ? { id: "advance-1", receiptId: receiptId, customerId, billingCaseId }
      : null,
    invoiceApplications: purpose === "INVOICE_PAYMENT"
      ? [{ id: "invoice-application-1", receiptId, invoiceId, amountIrr }]
      : [],
  };
  return receipt;
}

function makeDb(overrides: Record<string, unknown> = {}) {
  const revisions = new Map<string, any>();
  const accounts: Record<string, any> = {
    PAYMENT_GATEWAY_CLEARING: { code: "PAYMENT_GATEWAY_CLEARING", normalSide: "DEBIT", status: "ACTIVE" },
    INVOICE_SETTLEMENT_CLEARING: { code: "INVOICE_SETTLEMENT_CLEARING", normalSide: "CREDIT", status: "ACTIVE" },
    CUSTOMER_ADVANCE_LIABILITY: { code: "CUSTOMER_ADVANCE_LIABILITY", normalSide: "CREDIT", status: "ACTIVE" },
  };
  const db: any = {
    paymentReceipt: { findUnique: vi.fn(async () => null) },
    advanceApplication: { findUnique: vi.fn(async () => null) },
    ledgerAccount: {
      findUnique: vi.fn(async ({ where }: any) => accounts[where.code] ?? null),
    },
    financialPostingGuardRevision: {
      findUnique: vi.fn(async ({ where }: any) =>
        revisions.get(where.kind_subjectKey.kind + ":" + where.kind_subjectKey.subjectKey) ?? null
      ),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: "guard-" + revisions.size, ...data };
        revisions.set(data.kind + ":" + data.subjectKey, row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = [...revisions.values()].find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    ...overrides,
  };
  return { db, revisions, accounts };
}

function makeAdapter() {
  const adapter = {
    post: vi.fn(async () => ({ status: "POSTED" as const, journalId: "journal-test-1" })),
  };
  return adapter as unknown as PostingEnvelopeV2Adapter & { post: ReturnType<typeof vi.fn> };
}

describe("financial source posting builders", () => {
  beforeEach(() => {
    amountDueMock.getInvoiceAmountDueSnapshot.mockReset();
  });

  it("posts a verified invoice receipt to settlement clearing without allocation", async () => {
    const receipt = makeReceipt("INVOICE_PAYMENT");
    const { db } = makeDb();
    db.paymentReceipt.findUnique.mockResolvedValue(receipt);
    const adapter = makeAdapter();

    const result = await postVerifiedZarinpalReceiptToLedger(db, receipt.id, adapter);

    expect(result).toEqual({ ok: true, status: "POSTED", journalId: "journal-test-1" });
    const input = adapter.post.mock.calls[0][0];
    expect(input.envelope.posting.eventType).toBe("ZARINPAL_INVOICE_RECEIPT");
    expect(input.envelope.posting.policy).toBeNull();
    expect(input.envelope.journal.lines).toEqual([
      expect.objectContaining({ accountCode: "PAYMENT_GATEWAY_CLEARING", side: "DEBIT", amountIrr: "250000" }),
      expect.objectContaining({ accountCode: "INVOICE_SETTLEMENT_CLEARING", side: "CREDIT", amountIrr: "250000" }),
    ]);
    expect(input.envelope.journal.lines.some((line: any) => /TECHNICIAN|COMMISSION|TAX/.test(line.accountCode))).toBe(false);
  });

  it("keeps a verified customer advance in customer-advance liability until application", async () => {
    const receipt = makeReceipt("CUSTOMER_ADVANCE");
    const { db } = makeDb();
    db.paymentReceipt.findUnique.mockResolvedValue(receipt);
    const adapter = makeAdapter();

    const result = await postVerifiedZarinpalReceiptToLedger(db, receipt.id, adapter);

    expect(result.ok).toBe(true);
    const input = adapter.post.mock.calls[0][0];
    expect(input.envelope.posting.eventType).toBe("ZARINPAL_CUSTOMER_ADVANCE_RECEIPT");
    expect(input.envelope.journal.lines[1]).toMatchObject({
      accountCode: "CUSTOMER_ADVANCE_LIABILITY",
      side: "CREDIT",
      amountIrr: "250000",
    });
    expect(input.envelope.journal.lines[1].accountCode).not.toBe("INVOICE_SETTLEMENT_CLEARING");
  });

  it("moves only the same-case applied advance amount into settlement clearing", async () => {
    const receipt = makeReceipt("CUSTOMER_ADVANCE");
    const application = {
      id: "advance-application-1",
      advanceId: "advance-1",
      invoiceId: "invoice-1",
      amountIrr: BigInt(80000),
      idempotencyKey: "advance-application:v1:advance-1:invoice-1:1",
      createdAt: new Date("2026-12-28T05:01:00.000Z"),
      advance: {
        id: "advance-1",
        receiptId: receipt.id,
        customerId: receipt.customerId,
        billingCaseId: receipt.billingCaseId,
        receipt,
        applications: [{
          id: "advance-application-1",
          advanceId: "advance-1",
          invoiceId: "invoice-1",
          amountIrr: BigInt(80000),
        }],
        refunds: [],
      },
      invoice: {
        id: "invoice-1",
        billingCase: {
          id: receipt.billingCaseId,
          customerId: receipt.customerId,
          invoiceId: "invoice-1",
        },
      },
    };
    const { db } = makeDb();
    db.advanceApplication.findUnique.mockResolvedValue(application);
    amountDueMock.getInvoiceAmountDueSnapshot.mockResolvedValue({
      invoiceId: "invoice-1",
      billingCaseId: receipt.billingCaseId,
      customerId: receipt.customerId,
      grossAmountIrr: 250000,
      verifiedInvoicePaymentsAppliedIrr: 0,
      advanceApplicationsAppliedIrr: 80000,
      amountDueIrr: 170000,
      unappliedAdvanceIrr: 170000,
    });
    const adapter = makeAdapter();

    const result = await postCustomerAdvanceApplicationToLedger(db, application.id, adapter);

    expect(result.ok).toBe(true);
    const input = adapter.post.mock.calls[0][0];
    expect(input.envelope.posting.eventType).toBe("CUSTOMER_ADVANCE_APPLIED");
    expect(input.envelope.journal.lines).toEqual([
      expect.objectContaining({ accountCode: "CUSTOMER_ADVANCE_LIABILITY", side: "DEBIT", amountIrr: "80000" }),
      expect.objectContaining({ accountCode: "INVOICE_SETTLEMENT_CLEARING", side: "CREDIT", amountIrr: "80000" }),
    ]);
  });

  it("fails closed when the account chart is not active", async () => {
    const receipt = makeReceipt("INVOICE_PAYMENT");
    const { db, accounts } = makeDb();
    db.paymentReceipt.findUnique.mockResolvedValue(receipt);
    accounts.INVOICE_SETTLEMENT_CLEARING.status = "SUSPENDED";
    const adapter = makeAdapter();

    const result = await postVerifiedZarinpalReceiptToLedger(db, receipt.id, adapter);

    expect(result).toEqual({ ok: false, code: "ACCOUNT_NOT_ALLOWED" });
    expect(adapter.post).not.toHaveBeenCalled();
  });

  it("does not reactivate a suspended event registry revision", async () => {
    const receipt = makeReceipt("INVOICE_PAYMENT");
    const { db, revisions } = makeDb();
    db.paymentReceipt.findUnique.mockResolvedValue(receipt);
    revisions.set("EVENT_TYPE:ZARINPAL_INVOICE_RECEIPT:PaymentReceipt", {
      id: "revoked-event",
      kind: "EVENT_TYPE",
      subjectKey: "ZARINPAL_INVOICE_RECEIPT:PaymentReceipt",
      revision: "ledger-event-v1",
      status: "SUSPENDED",
    });
    const adapter = makeAdapter();

    const result = await postVerifiedZarinpalReceiptToLedger(db, receipt.id, adapter);

    expect(result).toEqual({ ok: false, code: "EVENT_TYPE_NOT_ALLOWED" });
    expect(adapter.post).not.toHaveBeenCalled();
  });
});
