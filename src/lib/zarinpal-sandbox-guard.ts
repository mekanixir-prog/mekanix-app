export type ZarinpalSandboxEnvironment = {
  NODE_ENV?: string;
  PAYMENT_PROVIDER?: string;
  ZARINPAL_MERCHANT_ID?: string;
};

export function isZarinpalSandboxEnabled(
  env: ZarinpalSandboxEnvironment = process.env,
): boolean {
  return env.NODE_ENV !== "production" &&
    env.PAYMENT_PROVIDER?.trim().toLowerCase() === "zarinpal" &&
    Boolean(env.ZARINPAL_MERCHANT_ID?.trim());
}
