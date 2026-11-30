const sensitiveTokens = new Set([
  "password", "passwd", "otp", "secret", "token", "authorization", "cookie",
  "cvv", "cvc", "iban", "sheba", "balance", "amount", "price", "rate", "fee", "financial",
]);

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase();
  const tokens = normalized.split("_").filter(Boolean);
  if (tokens.some((token) => sensitiveTokens.has(token))) return true;
  return /(^|_)(card|account|payment|gateway)_(number|payload)(_|$)/.test(normalized);
}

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
    if (isSensitiveAuditKey(key)) continue;
    const redacted = redactAuditSnapshot(nested);
    if (redacted !== undefined) result[key] = redacted;
  }
  return result;
}
