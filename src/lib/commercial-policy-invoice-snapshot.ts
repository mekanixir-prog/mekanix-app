import { getDbForLib } from "@/lib/db-access";
import {
  COMMERCIAL_POLICY_KEY,
  validateCommercialPolicy,
  type CommercialPolicy,
} from "@/lib/commercial-policy";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type CommercialPolicyInvoiceSnapshot = {
  version: number;
  snapshot: string;
};

/**
 * Normalize a persisted versioned policy into the immutable invoice snapshot.
 * This deliberately snapshots policy only; it does not calculate tax,
 * commission, settlement, withdrawal, or any money movement.
 */
export function buildCommercialPolicyInvoiceSnapshot(
  storedValue: string,
  capturedAt = new Date().toISOString(),
): CommercialPolicyInvoiceSnapshot {
  let stored: unknown;
  try {
    stored = JSON.parse(storedValue);
  } catch {
    throw new Error("سیاست تجاری ذخیره‌شده قابل‌خواندن نیست");
  }
  if (!isRecord(stored) || !isRecord(stored.current)) {
    throw new Error("ساختار نسخه جاری سیاست تجاری نامعتبر است");
  }

  const current = stored.current;
  if (current.currency !== "IRR" || current.displayCurrency !== "IRR") throw new Error("واحد سیاست تجاری برای Snapshot فاکتور صریحاً IRR نیست");
  if (current.schemaVersion !== 2) throw new Error("نسخه ساختار سیاست تجاری برای Snapshot فاکتور قدیمی است");
  if (typeof current.version !== "number" || !Number.isSafeInteger(current.version) ||
      current.version < 1 || current.version > 1_000_000 ||
      typeof current.effectiveAt !== "string" ||
      typeof current.updatedAt !== "string" ||
      typeof current.updatedBy !== "string") {
    throw new Error("فراداده نسخه سیاست تجاری نامعتبر است");
  }

  const policy = validateCommercialPolicy(current) as Omit<
    CommercialPolicy,
    "schemaVersion" | "version" | "currency" | "displayCurrency" | "effectiveAt" | "updatedAt" | "updatedBy"
  >;
  const snapshot = {
    schemaVersion: 2,
    version: current.version,
    currency: "IRR",
    displayCurrency: "IRR",
    effectiveAt: current.effectiveAt,
    updatedAt: current.updatedAt,
    updatedBy: current.updatedBy,
    capturedAt,
    policy,
  };

  return {
    version: current.version,
    snapshot: JSON.stringify(snapshot),
  };
}

/**
 * Read the currently persisted policy at invoice issuance time. A missing
 * policy is represented explicitly as null for backward-compatible rollout;
 * malformed persisted data fails closed and prevents issuing a new invoice.
 */
export async function getCommercialPolicyInvoiceSnapshot(): Promise<CommercialPolicyInvoiceSnapshot | null> {
  const db = await getDbForLib();
  const row = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
  if (!row) return null;
  return buildCommercialPolicyInvoiceSnapshot(row.value);
}
