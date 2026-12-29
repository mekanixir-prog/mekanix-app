// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/invoices/[id]/apply-advance/route";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDbForLib: vi.fn(),
  rateLimitAsync: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
  applyAdvances: vi.fn(),
  postApplication: vi.fn(),
  postGrossSettlement: vi.fn(),
  postReceipt: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/db-access", () => ({ getDbForLib: mocks.getDbForLib }));
vi.mock("@/lib/no-store", () => ({ withNoStore: (handler: unknown) => handler }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimitAsync: mocks.rateLimitAsync,
  getClientId: () => "test-client",
  RATE_LIMITS: { PAYMENT: { max: 10, windowMs: 60_000 } },
}));
vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: mocks.inspectLegacyPrepayEvidence,
}));
vi.mock("@/lib/finance/advance-application-service", () => ({
  applyAvailableCustomerAdvancesToInvoice: mocks.applyAdvances,
  AdvanceApplicationPersistenceError: class AdvanceApplicationPersistenceError extends Error {
    code: string;
    constructor(code: string) { super(code); this.code = code; }
  },
}));
vi.mock("@/lib/finance/financial-source-posting", () => ({
  postCustomerAdvanceApplicationToLedger: mocks.postApplication,
  postInvoiceGrossSettlementToLedger: mocks.postGrossSettlement,
  postVerifiedZarinpalReceiptToLedger: mocks.postReceipt,
}));

const snapshot = {
  invoiceId: "invoice-1",
  billingCaseId: "billing-case-1",
  customerId: "customer-1",
  grossAmountIrr: 250_000,
  verifiedInvoicePaymentsAppliedIrr: 0,
  advanceApplicationsAppliedIrr: 80_000,
  amountDueIrr: 170_000,
  unappliedAdvanceIrr: 0,
};

function makeDb(applications = [{ id: "application-1", advance: { billingCaseId: "billing-case-1", receiptId: "receipt-1" } }]) {
  return {
    invoice: {
      findUnique: vi.fn().mockResolvedValue({
        id: "invoice-1",
        jobId: "job-1",
        status: "SENT",
        currency: "IRR",
        financialUnitStatus: "VERIFIED_IRR",
        job: {
          prepayPaid: false,
          request: { customer: { id: "customer-1", userId: "user-1" } },
        },
      }),
    },
    payment: { findUnique: vi.fn().mockResolvedValue(null) },
    advanceApplication: { findMany: vi.fn().mockResolvedValue(applications) },
    paymentAttempt: { findFirst: vi.fn().mockResolvedValue(null) },
  };
}

function request() {
  return new Request("https://mekanix.test/api/invoices/invoice-1/apply-advance", { method: "POST" });
}

describe("invoice advance route ledger bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ role: "CUSTOMER", userId: "user-1" });
    mocks.rateLimitAsync.mockResolvedValue({ success: true, unavailable: false, resetMs: 0 });
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
    mocks.applyAdvances.mockResolvedValue({
      status: "APPLIED",
      applicationsCreated: 1,
      appliedAmountIrr: 80_000,
      snapshot,
    });
    mocks.postApplication.mockResolvedValue({ ok: true, status: "POSTED", journalId: "journal-1" });
    mocks.postGrossSettlement.mockResolvedValue({ ok: true, status: "NOT_READY" });
    mocks.postReceipt.mockResolvedValue({ ok: true, status: "POSTED", journalId: "receipt-journal-1" });
  });

  it("posts every same-BillingCase application before reporting success", async () => {
    const db = makeDb();
    mocks.getDbForLib.mockResolvedValue(db);

    const response = await (POST as any)(request(), { params: Promise.resolve({ id: "invoice-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, ledgerPostingStatus: "POSTED", amountAppliedIrr: 80_000 });
    expect(mocks.postApplication).toHaveBeenCalledWith(db, "application-1");
  });

  it("returns retryable pending when an application exists but its journal is not posted", async () => {
    const db = makeDb();
    mocks.getDbForLib.mockResolvedValue(db);
    mocks.postApplication.mockResolvedValue({ ok: false, code: "ACCOUNT_NOT_ALLOWED" });

    const response = await (POST as any)(request(), { params: Promise.resolve({ id: "invoice-1" }) });
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      ok: false,
      code: "LEDGER_POSTING_PENDING",
      applicationsCreated: 1,
      amountAppliedIrr: 80_000,
      settlementStatus: "NOT_SETTLED",
    });
  });

  it("posts the gross invoice settlement once all verified payments and same-case advances cover it", async () => {
    const db = makeDb();
    mocks.getDbForLib.mockResolvedValue(db);
    mocks.applyAdvances.mockResolvedValue({
      status: "ALREADY_APPLIED",
      applicationsCreated: 0,
      appliedAmountIrr: 0,
      snapshot: { ...snapshot, amountDueIrr: 0, advanceApplicationsAppliedIrr: 80_000 },
    });
    mocks.postGrossSettlement.mockResolvedValue({ ok: true, status: "POSTED", journalId: "gross-journal-1" });

    const response = await (POST as any)(request(), { params: Promise.resolve({ id: "invoice-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.postGrossSettlement).toHaveBeenCalledWith(db, "invoice-1");
    expect(body).toMatchObject({
      settlementStatus: "GROSS_CLEARED",
      grossSettlementStatus: "POSTED",
      ledgerPostingStatus: "POSTED",
    });
  });

  it("does not post an application owned by another BillingCase", async () => {
    const db = makeDb([{ id: "foreign-application", advance: { billingCaseId: "billing-case-other", receiptId: "receipt-foreign" } }]);
    mocks.getDbForLib.mockResolvedValue(db);

    const response = await (POST as any)(request(), { params: Promise.resolve({ id: "invoice-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.ledgerPostingStatus).toBe("NOT_REQUIRED");
    expect(mocks.postApplication).not.toHaveBeenCalled();
  });
});
