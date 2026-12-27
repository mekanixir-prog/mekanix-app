// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/payments/zarinpal/initiate/route";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  invoiceFindUnique: vi.fn(),
  billingCaseFindUnique: vi.fn(),
  paymentFindUnique: vi.fn(),
  receiptFindFirst: vi.fn(),
  invoicePaymentApplicationFindFirst: vi.fn(),
  advanceApplicationFindFirst: vi.fn(),
  customerAdvanceFindFirst: vi.fn(),
  paymentAttemptFindUnique: vi.fn(),
  paymentAttemptCreate: vi.fn(),
  readIdempotencyKey: vi.fn(),
  requestFingerprint: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    invoice: { findUnique: mocks.invoiceFindUnique },
    billingCase: { findUnique: mocks.billingCaseFindUnique },
    payment: { findUnique: mocks.paymentFindUnique },
    paymentReceipt: { findFirst: mocks.receiptFindFirst },
    invoicePaymentApplication: { findFirst: mocks.invoicePaymentApplicationFindFirst },
    advanceApplication: { findFirst: mocks.advanceApplicationFindFirst },
    customerAdvance: { findFirst: mocks.customerAdvanceFindFirst },
    paymentAttempt: {
      findUnique: mocks.paymentAttemptFindUnique,
      create: mocks.paymentAttemptCreate,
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

vi.mock("@/lib/money/provenance", () => ({
  toSafeIntegerIrr: (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) ? value : null,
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
    mocks.requireAuth.mockResolvedValue({ userId: "user-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValue(invoice);
    mocks.billingCaseFindUnique.mockResolvedValue({
      id: "billing-case-1",
      customerId: "customer-1",
    });
    mocks.paymentFindUnique.mockResolvedValue(null);
    mocks.receiptFindFirst.mockResolvedValue(null);
    mocks.invoicePaymentApplicationFindFirst.mockResolvedValue(null);
    mocks.advanceApplicationFindFirst.mockResolvedValue(null);
    mocks.customerAdvanceFindFirst.mockResolvedValue(null);
    mocks.paymentAttemptFindUnique.mockResolvedValue(null);
    mocks.paymentAttemptCreate.mockResolvedValue({ id: "attempt-1" });
    mocks.readIdempotencyKey.mockReturnValue("idem-1");
    mocks.requestFingerprint.mockResolvedValue("sha256:" + "b".repeat(64));
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks any legacy invoice Payment row before creating a new gross payment attempt", async () => {
    mocks.paymentFindUnique.mockResolvedValue({ id: "legacy-payment-1", status: "FAILED" });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("LEGACY_PAYMENT_RECONCILIATION_REQUIRED");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("blocks an invoice with prior advance applications instead of charging the gross total again", async () => {
    mocks.advanceApplicationFindFirst.mockResolvedValue({ id: "advance-application-1" });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVOICE_BALANCE_RECONCILIATION_REQUIRED");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("blocks an unapplied customer advance until the transactional amount-due service exists", async () => {
    mocks.customerAdvanceFindFirst.mockResolvedValue({ id: "advance-1" });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVOICE_BALANCE_RECONCILIATION_REQUIRED");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
  });

  it("blocks legacy prepayment evidence before reading or creating a payment attempt", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "LEGACY_PREPAY_EVIDENCE",
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("PREPAY_RECONCILIATION_REQUIRED");
    expect(mocks.paymentAttemptCreate).not.toHaveBeenCalled();
    expect(mocks.paymentFindUnique).not.toHaveBeenCalled();
  });
});
