const sensitiveKey = /(password|passwd|otp|secret|token|authorization|cookie|payment.?payload|gateway.?payload|card.?number|cvv|cvc|iban|sheba|account.?number|balance|amount|base.?price|price|rate|fee|financial)/i;

/** Remove credential and financial identifiers before snapshots enter AuditLog. */
export function redactAuditSnapshot(value: unknown): unknown {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map(redactAuditSnapshot);
  if (!value || typeof value !== "object") {
    if (typeof value === "string") return value.slice(0, 500);
    if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
    return undefined;
  }
  const result: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (sensitiveKey.test(key)) continue;
    const redacted = redactAuditSnapshot(nested);
    if (redacted !== undefined) result[key] = redacted;
  }
  return result;
}
