/**
 * Stable account bucket based on an internal database identifier.
 * Never derive a rate-limit key from a password or raw login identifier.
 */
export function createAdminAccountRateLimitKey(adminId: string | null | undefined): string {
  const normalized = typeof adminId === "string" ? adminId.trim() : "";
  return normalized ? `admin:${normalized}` : "unknown";
}
