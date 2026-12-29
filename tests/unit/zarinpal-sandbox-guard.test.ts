import { afterEach, describe, expect, it, vi } from "vitest";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";

const stagingSandbox = {
  NODE_ENV: "production",
  MEKANIX_DEPLOYMENT_ENV: "staging",
  MEKANIX_ZARINPAL_SANDBOX_ENABLED: "true",
  PAYMENT_PROVIDER: "zarinpal",
  ZARINPAL_MERCHANT_ID: "staging-sandbox-merchant",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Zarinpal sandbox gate", () => {
  it("enables explicitly selected and credentialed development/test sandboxes", () => {
    expect(isZarinpalSandboxEnabled({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "sandbox-merchant",
    })).toBe(true);
    expect(isZarinpalSandboxEnabled({
      NODE_ENV: "test",
      PAYMENT_PROVIDER: "ZARINPAL",
      ZARINPAL_MERCHANT_ID: "sandbox-merchant",
    })).toBe(true);
  });

  it("allows a production build only when deployment is explicitly staging and sandbox opt-in is true", () => {
    expect(isZarinpalSandboxEnabled(stagingSandbox)).toBe(true);
    const provider = getZarinpalSandboxProvider(stagingSandbox);
    expect(provider.create).toBeTypeOf("function");
    expect(provider.verify).toBeTypeOf("function");
  });

  it("always calls the Sandbox host for staging-built payment requests and verification", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { code: 100, authority: "sandbox-authority" },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { code: 100, ref_id: 123456 },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const provider = getZarinpalSandboxProvider(stagingSandbox);
    const created = await provider.create({
      amount: 125000,
      description: "MEKANIX staging test",
      callbackUrl: "https://staging.mekanix.example/api/payments/zarinpal/callback",
      orderId: "staging-order-123",
    });
    const verified = await provider.verify("sandbox-authority", 125000, "staging-order-123");

    expect(created.success).toBe(true);
    expect(verified).toMatchObject({ success: true, amount: 125000, refId: "123456" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://sandbox.zarinpal.com/pg/v4/payment/request.json");
    expect(fetchMock.mock.calls[1][0]).toBe("https://sandbox.zarinpal.com/pg/v4/payment/verify.json");
  });

  it("never enables sandbox for a production deployment, even if the sandbox flag is accidentally set", () => {  it("never enables sandbox for a production deployment, even if the sandbox flag is accidentally set", () => {
    expect(isZarinpalSandboxEnabled({
      ...stagingSandbox,
      MEKANIX_DEPLOYMENT_ENV: "production",
    })).toBe(false);
    expect(isZarinpalSandboxEnabled({
      ...stagingSandbox,
      MEKANIX_DEPLOYMENT_ENV: undefined,
    })).toBe(false);
    expect(() => getZarinpalSandboxProvider({
      ...stagingSandbox,
      MEKANIX_DEPLOYMENT_ENV: "production",
    })).toThrow(/MEKANIX_DEPLOYMENT_ENV=staging/i);
  });

  it("fails closed when NODE_ENV is missing or unknown", () => {
    expect(isZarinpalSandboxEnabled({
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toBe(false);
    expect(() => getZarinpalSandboxProvider({
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toThrow(/development\/test/i);
  });

  it("requires explicit provider selection and a merchant ID", () => {
    expect(isZarinpalSandboxEnabled({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "simulator",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toBe(false);
    expect(isZarinpalSandboxEnabled({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "zarinpal",
    })).toBe(false);
    expect(() => getZarinpalSandboxProvider({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "zarinpal",
    })).toThrow(/ZARINPAL_MERCHANT_ID is required/i);
  });
});
