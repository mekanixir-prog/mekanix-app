// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/payments/zarinpal/initiate/route";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  invoiceFindUnique: vi.fn(),
  billingCaseFindUnique: vi.fn(),
  paymentFindUnique: vi.fn(),
  paymentAttemptUpdate: vi.fn(),
  ledgerJournalFindUnique: vi.fn(),
  readIdempotencyKey: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
  reserveZarinpalInvoicePaymentAttempt: vi.fn(),
  providerCreate: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    invoice: { findUnique: mocks.invoiceFindUnique },
    billingCase: { findUnique: mocks.billingCaseFindUnique },
    payment: { findUnique: mocks.paymentFindUnique },
    paymentAttempt: { update: mocks.paymentAttemptUpdate },
    ledgerJournal: { findUnique: mocks.ledgerJournalFindUnique },
  })),
}));

vi.mock("@/lib/idempotency", () => ({
  readIdempotencyKey: mocks.readIdempotencyKey,
}));

vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: mocks.inspectLegacyPrepayEvidence,
}));

vi.mock("@/lib/finance/payment-attempt-reservation", () => {
  class MockInvoicePaymentReservationError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    InvoicePaymentReservationError: MockInvoicePaymentReservationError,
    reserveZarinpalInvoicePaymentAttempt: mocks.reserveZarinpalInvoicePaymentAttempt,
  };
});

vi.mock("@/lib/rate-limit", () => ({
  getClientId: () => "test-client",
  rateLimitAsync: vi.fn(async () => ({ success: true, unavailable: false })),
  RATE_LIMITS: { PAYMENT: { max: 10, windowMs: 60_000 } },
}));

vi.mock("@/lib/payment-provider", () => ({
  getZarinpalSandboxProvider: vi.fn(() => ({
    create: mocks.providerCreate,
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

const reserved = {
  status: "RESERVED",
  amountIrr: 80_000,
  attempt: {
    id: "attempt-1",
    orderId: "order-1",
    status: "INITIATION_PENDING",
    providerAuthority: null,
    expiresAt: new Date("2026-12-27T10:00:00.000Z"),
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
    vi.stubEnv("MEKANIX_PUBLIC_BASE_URL", "https://mekanix.test");
    mocks.requireAuth.mockResolvedValue({ userId: "user-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValue(invoice);
    mocks.billingCaseFindUnique.mockResolvedValue({
      id: "billing-case-1",
      customerId: "customer-1",
    });
    mocks.paymentFindUnique.mockResolvedValue(null);
    mocks.paymentAttemptUpdate.mockResolvedValue({ id: "attempt-1" });
    mocks.ledgerJournalFindUnique.mockResolvedValue({
      id: "invoice-journal-1", status: "POSTED", eventType: "INVOICE_ISSUED_GROSS", sourceId: "invoice-1",
      currency: "IRR", debitTotalIrr: 125_000, creditTotalIrr: 125_000,
    });
    mocks.readIdempotencyKey.mockReturnValue("idem-1");
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
    mocks.reserveZarinpalInvoicePaymentAttempt.mockResolvedValue(reserved);
    mocks.providerCreate.mockResolvedValue({
      success: true,
      authority: "A0001",
      paymentUrl: "https://sandbox.zarinpal.com/pg/StartPay/A0001",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks gateway reservation until the invoice-issuance journal is posted", async () => {
    mocks.ledgerJournalFindUnique.mockResolvedValue(null);

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.code).toBe("INVOICE_LEDGER_POSTING_PENDING");
    expect(mocks.reserveZarinpalInvoicePaymentAttempt).not.toHaveBeenCalled();
    expect(mocks.providerCreate).not.toHaveBeenCalled();
  });

  it("blocks any legacy invoice Payment row before reservation", async () => {
    mocks.paymentFindUnique.mockResolvedValue({ id: "legacy-payment-1", status: "FAILED" });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("LEGACY_PAYMENT_RECONCILIATION_REQUIRED");
    expect(mocks.reserveZarinpalInvoicePaymentAttempt).not.toHaveBeenCalled();
  });

  it("blocks an unapplied customer advance before gateway initiation", async () => {
    const ReservationError = (await import("@/lib/finance/payment-attempt-reservation")).InvoicePaymentReservationError;
    mocks.reserveZarinpalInvoicePaymentAttempt.mockRejectedValue(new ReservationError("CUSTOMER_ADVANCE_APPLICATION_REQUIRED"));

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");
    expect(mocks.providerCreate).not.toHaveBeenCalled();
  });

  it("does not initiate a gateway payment when verified evidence already covers the invoice", async () => {
    const ReservationError = (await import("@/lib/finance/payment-attempt-reservation")).InvoicePaymentReservationError;
    mocks.reserveZarinpalInvoicePaymentAttempt.mockRejectedValue(new ReservationError("INVOICE_BALANCE_ALREADY_COVERED"));

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVOICE_BALANCE_ALREADY_COVERED");
    expect(mocks.providerCreate).not.toHaveBeenCalled();
  });

  it("uses the atomically reserved remaining due instead of the gross invoice total", async () => {
    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.amount).toBe(80_000);
    expect(mocks.reserveZarinpalInvoicePaymentAttempt).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        invoiceId: "invoice-1",
        payerUserId: "user-1",
        customerId: "customer-1",
        idempotencyKey: "idem-1",
        expiresAt: expect.any(Date),
      }),
    );
    expect(mocks.providerCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 80_000,
      orderId: "order-1",
    }));
  });

  it("blocks legacy prepayment evidence before payment reservation", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "LEGACY_PREPAY_EVIDENCE",
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("PREPAY_RECONCILIATION_REQUIRED");
    expect(mocks.reserveZarinpalInvoicePaymentAttempt).not.toHaveBeenCalled();
  });

  it("reuses a previously reserved redirect without creating another provider request", async () => {
    mocks.reserveZarinpalInvoicePaymentAttempt.mockResolvedValue({
      status: "REUSED",
      amountIrr: 80_000,
      attempt: {
        ...reserved.attempt,
        status: "REDIRECT_READY",
        providerAuthority: "A0001",
      },
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.reused).toBe(true);
    expect(body.orderId).toBe("order-1");
    expect(mocks.providerCreate).not.toHaveBeenCalled();
  });
});
