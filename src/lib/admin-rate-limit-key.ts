import { createHmac } from "node:crypto";

/**
 * Creates a stable, opaque rate-limit bucket from a login identifier.
 * This is not a password hash; passwords are verified by the bcrypt auth layer.
 */
export function createAdminAccountRateLimitKey(identifier: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(identifier.trim().toLowerCase())
    .digest("hex");
}
