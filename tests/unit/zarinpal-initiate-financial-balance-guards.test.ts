// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/payments/zarinpal/initiate/route";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  invoiceFindUnique: vi.fn(),
  billingCaseFindUnique: vi.fn(),
  paymentFindUnique: vi.fn(),
  paymentAttemptFindUnique: vi.fn(),
  paymentAttemptCreate: vi.fn(),
  paymentAttemptUpdate: vi.fn(),
  readIdempotencyKey: vi.fn(),
  requestFingerprint: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
  getInvoiceAmountDueSnapshot: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    invoice: { findUnique: mocks.invoiceFindUnique },
    billingCase: { findUnique: mocks.billingCaseFindUnique },
    payment: { findUnique: mocks.paymentFindUnique },
    paymentAttempt: {
      findUnique: mocks.paymentAttemptFindUnique,
      create: mocks.paymentAttemptCreate,
      update: mocks.paymentAttemptUpdate,
    },
  })),
}));

vi.mock("@/lib/idempotency", () => ({
  readIdempotencyKey: mocks.readIdempotencyKey,
  requestFingerprint: mocks.requestFingerprint,
}));

vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: mocks.inspectLegacyPrepayEvidence,
}));

vi.mock("@/lib/finance/invoice-amount-due", () => ({
  getInvoiceAmountDueSnapshot: mocks.getInvoiceAmountDueSnapshot,
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientId: () => "test-client",
  rateLimitAsync: vi.fn(async () => ({ success: true, unavailable: false })),
  RATE_LIMITS: { PAYMENT: { max: 10, windowMs: 60_000 } },
}));

vi.mock("@/lib/payment-provider", () => ({
  getZarinpalSandboxProvider: vi.fn(() => ({
    create: vi.fn(),
  })),
}));

vi.mock("@/lib/zarinpal-sandbox-guard", () => ({
  isZarinpalSandboxEnabled: () => true,
}));

const invoice = {
  id: "invoice-1",
  code: "INV-1",
  jobId: "job-1",
  total: 125_000,
  currency: "IRR",
  financialUnitStatus: "VERIFIED_IRR",
  status: "SENT",
  job: {
    prepayPaid: false,
    request: { customer: { id: "customer-1", userId: "user-1" } },
  },
};

const noAdvanceBalance = {
  invoiceId: "invoice-1",
  billingCaseId: "billing-case-1",
  customerId: "customer-1",
  grossAmountIrr: 125_000,
  verifiedInvoicePaymentsAppliedIrr: 0,
  advanceApplicationsAppliedIrr: 0,
  amountDueIrr: 125_000,
  unappliedAdvanceIrr: 0,
};

function request() {
  return new Request("https://mekanix.test/api/payments/zarinpal/initiate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "idem-1",
    },
    body: JSON.stringify({ invoiceId: "invoice-1" }),
  });
}

describe("Zarinpal initiation financial-balance guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER", "zarinpal");
    vi.stubEnv("ZARINPAL_MERCHANT_ID", "sandbox-merchant");
    vi.stubEnv("MEKANIX_PUBLIC_BASE_URL", "");
    mocks.requireAuth.mockResolvedValue({ userId: "user-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValue(invoice);
    mocks.billingCaseFindUnique.mockResolvedValue({
      id: "billing-case-1",
      customerId: "customer-1",
    });
    mocks.paymentFindUnique.mockResolvedValue(null);
    mocks.paymentAttemptFindUnique.mockResolvedValue(null);
    mocks.paymentAttemptCreate.mockResolvedValue({ id: "attempt-1" });
    mocks.paymentAttemptUpdate.mockResolvedValue({ id: "attempt-1" });
    mocks.readIdempotencyKey.mockReturnValue("idem-1");
    mocks.requestFingerprint.mockResolvedValue("sha256:" + "b".repeat(64));
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue(noAdvanceBalance);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks any legacy invoice Payment row before creating a new attempt", async () => {
    mocks.paymentFindUnique.mockResolvedValue({ id: "legacy-payment-1", status: "FAILED" });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("LEGACY_PAYMENT_RECONCILIATION_REQUIRED");
    expect(mocks.getInvoiceAmountDueSnapshot).not.toHaveBeenCalled();
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("blocks an unapplied customer advance rather than charging the gross invoice", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...noAdvanceBalance,
      amountDueIrr: 95_000,
      unappliedAdvanceIrr: 30_000,
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");
    expect(body.amountDueIrr).toBe(95_000);
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("does not initiate a gateway payment when verified evidence already covers the invoice", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...noAdvanceBalance,
      verifiedInvoicePaymentsAppliedIrr: 125_000,
      amountDueIrr: 0,
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVOICE_BALANCE_ALREADY_COVERED");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("uses the remaining verified amount due instead of the gross invoice total", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...noAdvanceBalance,
      verifiedInvoicePaymentsAppliedIrr: 45_000,
      amountDueIrr: 80_000,
    });

    const response = await POST(request());

    // The test intentionally stops before the provider request because no
    // public callback base URL is configured.
    expect(response.status).toBe(503);
    expect(mocks.paymentAttemptCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        amountIrr: BigInt(80000),
        currency: "IRR",
        purpose: "INVOICE_PAYMENT",
      }),
    }));
    expect(mocks.requestFingerprint).toHaveBeenCalledWith(expect.objectContaining({
      amountIrr: 80_000,
      currency: "IRR",
    }));
  });

  it("blocks legacy prepayment evidence before amount-due calculation", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "LEGACY_PREPAY_EVIDENCE",
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("PREPAY_RECONCILIATION_REQUIRED");
    expect(mocks.getInvoiceAmountDueSnapshot).not.toHaveBeenCalled();
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("rejects an amount-due snapshot owned by another BillingCase", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...noAdvanceBalance,
      billingCaseId: "billing-case-other",
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("BILLING_CASE_MISMATCH");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });
});
