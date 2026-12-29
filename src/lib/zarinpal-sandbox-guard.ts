export type ZarinpalSandboxEnvironment = {
  NODE_ENV?: string;
  MEKANIX_DEPLOYMENT_ENV?: string;
  MEKANIX_ZARINPAL_SANDBOX_ENABLED?: string;
  PAYMENT_PROVIDER?: string;
  ZARINPAL_MERCHANT_ID?: string;
};

export function isZarinpalSandboxEnabled(
  env: ZarinpalSandboxEnvironment = process.env,
): boolean {
  const localRuntime = env.NODE_ENV === "development" || env.NODE_ENV === "test";
  // A production build may use the Sandbox adapter only when it is explicitly
  // identified as STAGING and separately opts in. A production deployment can
  // never enable Sandbox against its production database by setting one flag.
  const stagingRuntime =
    env.NODE_ENV === "production" &&
    env.MEKANIX_DEPLOYMENT_ENV?.trim().toLowerCase() === "staging" &&
    env.MEKANIX_ZARINPAL_SANDBOX_ENABLED === "true";

  return (localRuntime || stagingRuntime) &&
    env.PAYMENT_PROVIDER?.trim().toLowerCase() === "zarinpal" &&
    Boolean(env.ZARINPAL_MERCHANT_ID?.trim());
}
