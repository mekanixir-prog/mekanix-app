// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getBalance } from "@/app/api/invoices/[id]/balance/route";
import { POST as applyAdvance } from "@/app/api/invoices/[id]/apply-advance/route";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  invoiceFindUnique: vi.fn(),
  paymentFindUnique: vi.fn(),
  paymentAttemptFindFirst: vi.fn(),
  advanceApplicationFindMany: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
  getInvoiceAmountDueSnapshot: vi.fn(),
  applyAvailableCustomerAdvancesToInvoice: vi.fn(),
  rateLimitAsync: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    invoice: { findUnique: mocks.invoiceFindUnique },
    payment: { findUnique: mocks.paymentFindUnique },
    paymentAttempt: { findFirst: mocks.paymentAttemptFindFirst },
    advanceApplication: { findMany: mocks.advanceApplicationFindMany },
  })),
}));

vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: mocks.inspectLegacyPrepayEvidence,
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientId: () => "customer-test",
  rateLimitAsync: mocks.rateLimitAsync,
  RATE_LIMITS: { PAYMENT: { max: 10, windowMs: 60_000 } },
}));

vi.mock("@/lib/finance/invoice-amount-due", () => {
  class MockInvoiceAmountDueError extends Error {
    code: string;
    constructor(code: string) { super(code); this.code = code; }
  }
  return {
    InvoiceAmountDueError: MockInvoiceAmountDueError,
    getInvoiceAmountDueSnapshot: mocks.getInvoiceAmountDueSnapshot,
  };
});

vi.mock("@/lib/finance/financial-source-posting", () => ({
  postCustomerAdvanceApplicationToLedger: vi.fn(async () => ({ ok: true, status: "POSTED", journalId: "advance-journal" })),
  postVerifiedZarinpalReceiptToLedger: vi.fn(async () => ({ ok: true, status: "POSTED", journalId: "receipt-journal" })),
  postInvoiceGrossSettlementToLedger: vi.fn(async () => ({ ok: true, status: "NOT_READY" })),
}));

vi.mock("@/lib/finance/advance-application-service", () => {
  class MockAdvanceApplicationPersistenceError extends Error {
    code: string;
    constructor(code: string) { super(code); this.code = code; }
  }
  return {
    AdvanceApplicationPersistenceError: MockAdvanceApplicationPersistenceError,
    applyAvailableCustomerAdvancesToInvoice: mocks.applyAvailableCustomerAdvancesToInvoice,
  };
});

const invoice = {
  id: "invoice-1",
  jobId: "job-1",
  status: "SENT",
  currency: "IRR",
  financialUnitStatus: "VERIFIED_IRR",
  job: {
    prepayPaid: false,
    request: { customer: { id: "customer-1", userId: "user-1" } },
  },
};

const snapshot = {
  invoiceId: "invoice-1",
  billingCaseId: "billing-case-1",
  customerId: "customer-1",
  grossAmountIrr: 100_000,
  verifiedInvoicePaymentsAppliedIrr: 20_000,
  advanceApplicationsAppliedIrr: 30_000,
  amountDueIrr: 50_000,
  unappliedAdvanceIrr: 10_000,
};

function context() {
  return { params: Promise.resolve({ id: "invoice-1" }) };
}

function request() {
  return new Request("https://mekanix.test/api/invoices/invoice-1/apply-advance", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

describe("customer invoice balance and advance actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "user-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValue(invoice);
    mocks.paymentFindUnique.mockResolvedValue(null);
    mocks.paymentAttemptFindFirst.mockResolvedValue(null);
    mocks.advanceApplicationFindMany.mockResolvedValue([]);
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue(snapshot);
    mocks.applyAvailableCustomerAdvancesToInvoice.mockResolvedValue({
      status: "APPLIED",
      applicationsCreated: 1,
      appliedAmountIrr: 10_000,
      snapshot: { ...snapshot, amountDueIrr: 40_000, unappliedAdvanceIrr: 0 },
    });
    mocks.rateLimitAsync.mockResolvedValue({ success: true, unavailable: false, resetMs: 0 });
  });

  it("returns the read-only verified IRR balance to the owning customer", async () => {
    const response = await getBalance(new Request("https://mekanix.test"), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      invoiceId: "invoice-1",
      grossAmountIrr: 100_000,
      verifiedInvoicePaymentsAppliedIrr: 20_000,
      advanceApplicationsAppliedIrr: 30_000,
      amountDueIrr: 50_000,
      unappliedAdvanceIrr: 10_000,
      currency: "IRR",
    });
  });

  it("returns an active payment attempt so the customer cannot create a duplicate", async () => {
    mocks.paymentAttemptFindFirst.mockResolvedValue({
      status: "REVIEW_REQUIRED",
      expiresAt: new Date("2026-12-27T10:00:00.000Z"),
    });

    const response = await getBalance(new Request("https://mekanix.test"), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.activePaymentAttemptStatus).toBe("REVIEW_REQUIRED");
    expect(body.activePaymentAttemptExpiresAt).toBe("2026-12-27T10:00:00.000Z");
  });

  it("returns a resume URL for an unexpired Zarinpal redirect attempt", async () => {
    mocks.paymentAttemptFindFirst.mockResolvedValue({
      status: "REDIRECT_READY",
      providerAuthority: "A0001",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const response = await getBalance(new Request("https://mekanix.test"), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.activePaymentUrl).toBe("https://sandbox.zarinpal.com/pg/StartPay/A0001");
  });

  it("does not disclose balance to a different customer", async () => {
    mocks.requireAuth.mockResolvedValue({ userId: "user-other", role: "CUSTOMER" });

    const response = await getBalance(new Request("https://mekanix.test"), context());

    expect(response.status).toBe(403);
    expect(mocks.getInvoiceAmountDueSnapshot).not.toHaveBeenCalled();
  });

  it("blocks balance display when legacy prepayment evidence needs reconciliation", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "JOB_PREPAY_MARKER_PRESENT",
    });

    const response = await getBalance(new Request("https://mekanix.test"), context());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("PREPAY_RECONCILIATION_REQUIRED");
    expect(mocks.getInvoiceAmountDueSnapshot).not.toHaveBeenCalled();
  });

  it("applies the advance only for the owning customer and returns a fresh balance", async () => {
    const response = await applyAdvance(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      status: "APPLIED",
      amountAppliedIrr: 10_000,
      amountDueIrr: 40_000,
      unappliedAdvanceIrr: 0,
      settlementStatus: "NOT_SETTLED",
    });
    expect(mocks.applyAvailableCustomerAdvancesToInvoice).toHaveBeenCalledWith(
      expect.any(Object),
      "invoice-1",
    );
  });

  it("blocks advance application for another customer", async () => {
    mocks.requireAuth.mockResolvedValue({ userId: "user-other", role: "CUSTOMER" });

    const response = await applyAdvance(request(), context());

    expect(response.status).toBe(403);
    expect(mocks.applyAvailableCustomerAdvancesToInvoice).not.toHaveBeenCalled();
  });

  it("blocks advance application while legacy prepayment evidence remains unresolved", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "ORPHAN_LEGACY_PREPAY_RECORDS",
    });

    const response = await applyAdvance(request(), context());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("PREPAY_RECONCILIATION_REQUIRED");
    expect(mocks.applyAvailableCustomerAdvancesToInvoice).not.toHaveBeenCalled();
  });

  it("blocks advance application when a legacy Payment row exists", async () => {
    mocks.paymentFindUnique.mockResolvedValue({ id: "legacy-payment" });

    const response = await applyAdvance(request(), context());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("LEGACY_PAYMENT_RECONCILIATION_REQUIRED");
    expect(mocks.applyAvailableCustomerAdvancesToInvoice).not.toHaveBeenCalled();
  });

  it("blocks advance application when rate limiting is unavailable", async () => {
    mocks.rateLimitAsync.mockResolvedValue({ success: false, unavailable: true });

    const response = await applyAdvance(request(), context());

    expect(response.status).toBe(503);
    expect(mocks.applyAvailableCustomerAdvancesToInvoice).not.toHaveBeenCalled();
  });

  it("returns a retryable conflict when a payment attempt already owns the invoice", async () => {
    const ErrorClass = (await import("@/lib/finance/advance-application-service")).AdvanceApplicationPersistenceError;
    mocks.applyAvailableCustomerAdvancesToInvoice.mockRejectedValue(new ErrorClass("ADVANCE_APPLICATION_CONFLICT"));

    const response = await applyAdvance(request(), context());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("ADVANCE_APPLICATION_CONFLICT");
  });
});
