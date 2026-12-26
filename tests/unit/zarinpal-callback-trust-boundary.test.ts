// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/payments/zarinpal/callback/route";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  verify: vi.fn(),
  recordReceipt: vi.fn(),
  fingerprint: vi.fn(),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    paymentAttempt: {
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
  })),
}));

vi.mock("@/lib/payment-provider", () => ({
  getZarinpalSandboxProvider: vi.fn(() => ({ verify: mocks.verify })),
}));

vi.mock("@/lib/zarinpal-payment-attempt", () => ({
  recordZarinpalVerifiedReceiptAtomically: mocks.recordReceipt,
}));

vi.mock("@/lib/idempotency", () => ({
  requestFingerprint: mocks.fingerprint,
  getD1Binding: vi.fn(async () => null),
}));

const attempt = {
  id: "attempt-1",
  orderId: "order-1",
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
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("verifies with Zarinpal even when the browser callback says NOK", async () => {
    const response = await GET(callback("NOK"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      status: "VERIFIED",
      receiptId: "receipt-1",
      fulfillment: "NOT_APPLIED",
    });
    expect(mocks.verify).toHaveBeenCalledWith(
      attempt.providerAuthority,
      attempt.amountIrr,
      attempt.orderId,
    );
    expect(mocks.recordReceipt).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CANCELLED", activeInvoiceId: null }),
      }),
    );
  });

  it("keeps the invoice attempt slot locked when a NOK callback is not provider-verified", async () => {
    mocks.verify.mockResolvedValue({ success: false, refId: null, amount: null });

    const response = await GET(callback("NOK"));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe("ZARINPAL_VERIFICATION_NOT_CONFIRMED");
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

  it("allows a later server-side verification retry from REVIEW_REQUIRED", async () => {
    mocks.findUnique.mockResolvedValue({ ...attempt, status: "REVIEW_REQUIRED" });

    const response = await GET(callback("OK"));

    expect(response.status).toBe(200);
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
