const sensitiveTokens = new Set([
  "password", "passwd", "otp", "secret", "token", "authorization", "cookie", "payload",
  "cvv", "cvc", "iban", "sheba", "balance", "amount", "price", "rate", "fee", "financial",
  "phone", "mobile", "email", "national", "identity", "address", "location", "license", "vin", "serial",
  "postal", "postcode", "zip", "latitude", "longitude", "lat", "lng", "city", "plate", "birth", "birthdate", "dob",
]);

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase();
  const tokens = normalized.split("_").filter(Boolean);
  if (tokens.some((token) => sensitiveTokens.has(token))) return true;
  return (
    /^(name|username|user_name|admin_username|full_name|first_name|last_name|display_name|given_name|family_name)$/.test(normalized) ||
    /(^|_)(api|access|client|private|signing)_key(_|$)/.test(normalized) ||
    /(^|_)(user|customer|technician|driver|owner|first|last|full|display|given|family)_name$/.test(normalized) ||
    /(^|_)(card|account|payment|gateway)_(number|payload)(_|$)/.test(normalized) ||
    /(^|_)bank_account(_(number|id))?(_|$)/.test(normalized) ||
    /(^|_)session_(id|key)(_|$)/.test(normalized) ||
    /^(user|customer|technician)_id$/.test(normalized) ||
    /^(admin|customer|technician|driver|owner)_user_id$/.test(normalized)
  );
}

const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 500;

/** Remove personal, credential, and financial identifiers before snapshots enter AuditLog. */
export function redactAuditSnapshot(value: unknown): unknown {
  const ancestors = new Set<object>();

  function visit(current: unknown, depth: number): unknown {
    if (current instanceof Date) return Number.isNaN(current.getTime()) ? null : current.toISOString();
    if (typeof current === "bigint") return current.toString();
    if (typeof current === "string") return current.slice(0, MAX_STRING_LENGTH);
    if (typeof current === "number" || typeof current === "boolean" || current === null) return current;
    if (typeof current !== "object" || current === undefined) return undefined;
    if (depth >= MAX_DEPTH || ancestors.has(current)) return "[REDACTED]";

    ancestors.add(current);
    try {
      if (Array.isArray(current)) return current.slice(0, MAX_ARRAY_ITEMS).map((item) => visit(item, depth + 1));

      const entries: Array<[string, unknown]> = [];
      for (const [key, nested] of Object.entries(current as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS)) {
        // Never allow attacker-controlled prototype meta-properties into audit
        // snapshots. Object.fromEntries creates data properties rather than
        // invoking the legacy __proto__ setter on a normal object.
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        if (isSensitiveAuditKey(key)) continue;
        const redacted = visit(nested, depth + 1);
        if (redacted !== undefined) entries.push([key, redacted]);
      }
      return Object.fromEntries(entries);
    } finally {
      ancestors.delete(current);
    }
  }

  return visit(value, 0);
}
