import { describe, expect, it } from "vitest";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";

describe("Zarinpal sandbox gate", () => {
  it("enables only an explicitly selected and credentialed non-production sandbox", () => {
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

  it("fails closed in production even when the merchant credential exists", () => {
    expect(isZarinpalSandboxEnabled({
      NODE_ENV: "production",
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toBe(false);
    expect(() => getZarinpalSandboxProvider({
      NODE_ENV: "production",
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toThrow(/explicit development or test runtime/i);
  });

  it("fails closed when NODE_ENV is missing or unknown", () => {
    expect(isZarinpalSandboxEnabled({
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toBe(false);
    expect(() => getZarinpalSandboxProvider({
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "merchant",
    })).toThrow(/explicit development or test runtime/i);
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

  it("returns a provider only after the non-production guard passes", () => {
    const provider = getZarinpalSandboxProvider({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "zarinpal",
      ZARINPAL_MERCHANT_ID: "sandbox-merchant",
    });
    expect(provider.create).toBeTypeOf("function");
    expect(provider.verify).toBeTypeOf("function");
  });
});
