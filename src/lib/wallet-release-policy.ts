/**
 * Legacy PREPAY release is disabled in every environment until the reviewed
 * customer-advance liability and gross-first settlement lifecycle is complete.
 * Retain this compatibility export, but never enable a GET-triggered release.
 */
export function shouldUseLegacyWalletReleaseFallback(
  env: Record<string, string | undefined> = process.env,
): boolean {
  void env;
  return false;
}
