// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/payments/zarinpal/callback/route";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  verify: vi.fn(),
  recordReceipt: vi.fn(),
  postReceiptToLedger: vi.fn(),
  postGrossSettlement: vi.fn(),
  findReceipt: vi.fn(),
  fingerprint: vi.fn(),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    paymentAttempt: {
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
    paymentReceipt: {
      findUnique: mocks.findReceipt,
    },
  })),
}));

vi.mock("@/lib/payment-provider", () => ({
  getZarinpalSandboxProvider: vi.fn(() => ({ verify: mocks.verify })),
}));

vi.mock("@/lib/zarinpal-payment-attempt", () => ({
  recordZarinpalVerifiedReceiptAtomically: mocks.recordReceipt,
}));

vi.mock("@/lib/finance/financial-source-posting", () => ({
  postVerifiedZarinpalReceiptToLedger: mocks.postReceiptToLedger,
  postInvoiceGrossSettlementToLedger: mocks.postGrossSettlement,
}));

vi.mock("@/lib/idempotency", () => ({
  requestFingerprint: mocks.fingerprint,
  getD1Binding: vi.fn(async () => null),
}));

const attempt = {
  id: "attempt-1",
  orderId: "order-1",
  invoiceId: "invoice-1",
  invoice: { jobId: "job-1" },
  billingCase: { invoice: { id: "invoice-1", jobId: "job-1" } },
  provider: "ZARINPAL",
  providerAuthority: "A000000000000000000000000000001234",
  amountIrr: 125_000,
  status: "REDIRECT_READY",
  receipt: null,
};

function callback(status: string) {
  return new Request(
    `https://mekanix.test/api/payments/zarinpal/callback?orderId=order-1&Authority=${attempt.providerAuthority}&Status=${status}`,
  );
}

function expectCallbackRedirect(response: Response, status: string) {
  expect(response.status).toBe(303);
  const location = response.headers.get("location");
  expect(location).toBeTruthy();
  const target = new URL(location!);
  expect(target.pathname).toBe("/payment/callback");
  expect(target.searchParams.get("status")).toBe(status);
  expect(target.searchParams.get("invoiceId")).toBe("invoice-1");
  expect(target.searchParams.get("jobId")).toBe("job-1");
}

describe("Zarinpal callback browser-status trust boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER", "zarinpal");
    vi.stubEnv("ZARINPAL_MERCHANT_ID", "sandbox-merchant");
    mocks.findUnique.mockResolvedValue(attempt);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.verify.mockResolvedValue({ success: true, refId: "provider-ref-1", amount: 125_000 });
    mocks.fingerprint.mockResolvedValue("sha256:" + "a".repeat(64));
    mocks.recordReceipt.mockResolvedValue({ receiptId: "receipt-1", alreadyRecorded: false });
    mocks.postReceiptToLedger.mockResolvedValue({ ok: true, status: "POSTED", journalId: "journal-1" });
    mocks.postGrossSettlement.mockResolvedValue({ ok: true, status: "NOT_READY" });
    mocks.findReceipt.mockResolvedValue({ invoiceId: "invoice-1" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("verifies with Zarinpal even when the browser callback says NOK", async () => {
    const response = await GET(callback("NOK"));
    expectCallbackRedirect(response, "verified");
    expect(mocks.verify).toHaveBeenCalledWith(
      attempt.providerAuthority,
      attempt.amountIrr,
      attempt.orderId,
    );
    expect(mocks.recordReceipt).toHaveBeenCalledTimes(1);
    expect(mocks.postReceiptToLedger).toHaveBeenCalledWith(expect.anything(), "receipt-1");
    expect(mocks.postGrossSettlement).toHaveBeenCalledWith(expect.anything(), "invoice-1");
    expect(mocks.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CANCELLED", activeInvoiceId: null }),
      }),
    );
  });

  it("keeps the invoice attempt slot locked when a NOK callback is not provider-verified", async () => {
    mocks.verify.mockResolvedValue({ success: false, refId: null, amount: null });

    const response = await GET(callback("NOK"));
    expectCallbackRedirect(response, "review_required");
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
    expect(mocks.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: attempt.id, status: "VERIFYING" }),
        data: expect.objectContaining({
          status: "REVIEW_REQUIRED",
          failureCode: "PROVIDER_VERIFICATION_NOT_CONFIRMED",
        }),
      }),
    );
    const updateCalls = mocks.updateMany.mock.calls;
    const lastUpdate = updateCalls[updateCalls.length - 1]?.[0];
    expect(lastUpdate.data).not.toHaveProperty("activeInvoiceId");
  });


  it("rejects a callback whose Authority does not match the persisted attempt", async () => {
    const response = await GET(new Request(
      "https://mekanix.test/api/payments/zarinpal/callback?orderId=order-1&Authority=attacker-authority&Status=OK",
    ));

    expect(response.status).toBe(404);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
  });

  it("keeps the attempt under review when the verified amount differs from the persisted amount", async () => {
    mocks.verify.mockResolvedValue({ success: true, refId: "provider-ref-1", amount: 120_000 });

    const response = await GET(callback("OK"));
    expectCallbackRedirect(response, "review_required");
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
    const calls = mocks.updateMany.mock.calls;
    expect(calls[calls.length - 1]?.[0].data).toMatchObject({
      status: "REVIEW_REQUIRED",
      failureCode: "PROVIDER_VERIFICATION_NOT_CONFIRMED",
    });
  });

  it("retains the active attempt when provider verification times out", async () => {
    mocks.verify.mockRejectedValue(new Error("provider timeout"));

    const response = await GET(callback("OK"));
    expectCallbackRedirect(response, "pending");
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
    const calls = mocks.updateMany.mock.calls;
    const lastUpdate = calls[calls.length - 1]?.[0];
    expect(lastUpdate.data).toMatchObject({
      status: "REVIEW_REQUIRED",
      failureCode: "PROVIDER_VERIFY_UNAVAILABLE",
    });
    expect(lastUpdate.data).not.toHaveProperty("activeInvoiceId");
  });

  it("retains the attempt for reconciliation when receipt persistence fails after provider success", async () => {
    mocks.recordReceipt.mockRejectedValue(new Error("database write failed"));

    const response = await GET(callback("OK"));
    expectCallbackRedirect(response, "review_required");
    const calls = mocks.updateMany.mock.calls;
    expect(calls[calls.length - 1]?.[0].data).toMatchObject({
      status: "REVIEW_REQUIRED",
      failureCode: "VERIFIED_RECEIPT_PERSISTENCE_REQUIRES_RECONCILIATION",
    });
    expect(mocks.recordReceipt).toHaveBeenCalledTimes(1);
  });

  it("returns a pre-invoice advance callback to the invoice later linked to its BillingCase", async () => {
    const advanceAttempt = {
      ...attempt,
      invoiceId: null,
      invoice: null,
      billingCase: { invoice: { id: "invoice-1", jobId: "job-1" } },
    };
    mocks.findUnique.mockResolvedValue(advanceAttempt);
    mocks.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    mocks.verify.mockResolvedValue({ success: true, refId: "ref-advance-1", amount: 125_000 });
    mocks.recordReceipt.mockResolvedValue({ receiptId: "receipt-advance-1", alreadyRecorded: false });
    mocks.findReceipt.mockResolvedValue({ invoiceId: null });

    const response = await GET(callback("NOK"));

    expectCallbackRedirect(response, "verified");
    expect(mocks.recordReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      orderId: "order-1",
      amountIrr: 125_000,
    }));
    expect(mocks.postReceiptToLedger).toHaveBeenCalledWith(expect.anything(), "receipt-advance-1");
    expect(mocks.postGrossSettlement).not.toHaveBeenCalled();
  });

  it("keeps a verified receipt under review when its ledger journal cannot be posted", async () => {
    mocks.postReceiptToLedger.mockResolvedValue({ ok: false, code: "ACCOUNT_NOT_ALLOWED" });

    const response = await GET(callback("OK"));

    expectCallbackRedirect(response, "review_required");
    expect(mocks.recordReceipt).toHaveBeenCalledTimes(1);
    expect(mocks.postReceiptToLedger).toHaveBeenCalledWith(expect.anything(), "receipt-1");
    // The provider receipt is durable and the attempt remains VERIFIED.
    // A duplicate callback retries the idempotent journal posting operation.
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
  });

  it("returns the persisted receipt without a second provider call on duplicate callbacks", async () => {
    mocks.findUnique.mockResolvedValue({
      ...attempt,
      status: "VERIFIED",
      receipt: { id: "receipt-existing" },
    });

    const response = await GET(callback("NOK"));
    expectCallbackRedirect(response, "verified");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
    expect(mocks.postReceiptToLedger).toHaveBeenCalledWith(expect.anything(), "receipt-existing");
  });

  it("does not run a second verification while another callback owns the attempt", async () => {
    mocks.findUnique
      .mockResolvedValueOnce(attempt)
      .mockResolvedValueOnce({ ...attempt, status: "VERIFYING" })
      .mockResolvedValueOnce({ ...attempt, status: "VERIFYING" });
    mocks.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 });

    const response = await GET(callback("OK"));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("ATTEMPT_VERIFY_IN_PROGRESS");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
  });

  it("does not revive an expired attempt from a late browser callback", async () => {
    mocks.findUnique.mockResolvedValue({ ...attempt, status: "EXPIRED" });
    mocks.updateMany.mockResolvedValue({ count: 0 });

    const response = await GET(callback("OK"));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("ATTEMPT_STATE_CONFLICT");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.recordReceipt).not.toHaveBeenCalled();
  });

  it("allows a later server-side verification retry from REVIEW_REQUIRED", async () => {
    mocks.findUnique.mockResolvedValue({ ...attempt, status: "REVIEW_REQUIRED" });

    const response = await GET(callback("OK"));

    expectCallbackRedirect(response, "verified");
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.recordReceipt).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          id: attempt.id,
          status: { in: ["REDIRECT_READY", "REVIEW_REQUIRED"] },
        }),
      }),
    );
  });
});
