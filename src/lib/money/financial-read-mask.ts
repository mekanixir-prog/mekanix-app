import Decimal from "decimal.js";
import { isVerifiedIrrRecord } from "@/lib/money/record-provenance";

type FinancialRecord = Record<string, unknown>;

const WALLET_FIELDS = [
  "balance",
  "pendingBalance",
  "totalEarned",
  "totalCommission",
  "totalWithdrawn",
] as const;
const WALLET_TRANSACTION_FIELDS = [
  "grossAmount",
  "commissionAmount",
  "netAmount",
] as const;
const INVOICE_FIELDS = [
  "laborRate",
  "laborTotal",
  "partsTotal",
  "travelFee",
  "inspectionFee",
  "emergencyFee",
  "discount",
  "subtotal",
  "taxTotal",
  "total",
] as const;
export const TECHNICIAN_FEE_FIELDS = [
  "hourlyRate",
  "travelFeeBase",
  "inspectionFee",
  "inspectionFeeHeavy",
] as const;

/** Fail-closed projection for technician compensation and service fees. */
export function maskTechnicianFinancialData<T extends object>(technician: T): T {
  return maskFinancialFields(technician, TECHNICIAN_FEE_FIELDS);
}
const JOB_FIELDS = [
  "inspectionFee",
  "travelFee",
  "platformCommission",
  "netEarnings",
] as const;

/** Validate the stored representation without converting or rounding it. */
export function isSafeStoredIrrAmount(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (
    typeof value !== "number" &&
    typeof value !== "string" &&
    typeof value !== "bigint" &&
    !(typeof value === "object" && value !== null && "toString" in value)
  ) return false;

  try {
    const raw = typeof value === "object" && value !== null
      ? value.toString()
      : String(value);
    const amount = new Decimal(raw);
    return amount.isFinite() &&
      amount.isInteger() &&
      amount.abs().lte(Number.MAX_SAFE_INTEGER);
  } catch {
    return false;
  }
}

/** Validate a monetary amount that must be non-negative (fees, balances, invoice totals). */
export function isSafeNonNegativeStoredIrrAmount(value: unknown): boolean {
  if (!isSafeStoredIrrAmount(value)) return false;
  if (value === null || value === undefined) return true;
  try {
    const raw = typeof value === "object" && value !== null
      ? value.toString()
      : String(value);
    return new Decimal(raw).gte(0);
  } catch {
    return false;
  }
}

/** Sum stored IRR amounts without floating-point overflow or rounding. */
export function sumSafeStoredIrrAmounts(values: readonly unknown[]): number | null {
  try {
    let total = new Decimal(0);
    for (const value of values) {
      if (!isSafeStoredIrrAmount(value)) return null;
      if (value !== null && value !== undefined) {
        const raw = typeof value === "object" && value !== null
          ? value.toString()
          : String(value);
        total = total.plus(new Decimal(raw));
      }
    }
    if (!total.isFinite() || !total.isInteger() || total.abs().gt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    return total.toNumber();
  } catch {
    return null;
  }
}

/** Sum positive, verified IRR amounts only; any missing/unsafe row masks the aggregate. */
export function sumVerifiedPositiveIrrAmounts(values: readonly unknown[]): number | null {
  try {
    if (values.some((value) =>
      value === null ||
      value === undefined ||
      !isSafeStoredIrrAmount(value) ||
      !new Decimal(typeof value === "object" && value !== null ? value.toString() : String(value)).gt(0)
    )) {
      return null;
    }
    return sumSafeStoredIrrAmounts(values);
  } catch {
    return null;
  }
}

/** Any edit to a technician fee invalidates its previous IRR attestation. */
export function markFinancialRecordUnverifiedWhenFieldsChanged<T extends Record<string, unknown>>(
  data: T,
  financialFields: readonly string[],
): T & { financialUnitStatus?: string } {
  const changed = financialFields.some((field) => data[field] !== undefined);
  return changed ? { ...data, financialUnitStatus: "UNVERIFIED" } : data;
}

/**
 * Fail-closed projection for a record whose listed monetary fields share one
 * unit. Unknown/missing attestations never expose numeric values. A claimed
 * VERIFIED_IRR record with conflicting currency or invalid stored amounts is
 * returned as QUARANTINED. This function never mutates storage.
 */
export function maskFinancialFields<T extends object>(
  record: T,
  fields: readonly string[],
  currencyField?: string,
  allowNegativeFields: readonly string[] = [],
): T {
  const source = record as FinancialRecord;
  const currency = currencyField ? source[currencyField] : undefined;
  const currencyValid = currencyField === undefined || currency === "IRR";
  const verified = currencyValid &&
    isVerifiedIrrRecord(source.financialUnitStatus, currency) &&
    fields.every((field) => allowNegativeFields.includes(field)
      ? isSafeStoredIrrAmount(source[field])
      : isSafeNonNegativeStoredIrrAmount(source[field]));

  if (verified) return record;

  const claimedVerified = source.financialUnitStatus === "VERIFIED_IRR";
  const status = source.financialUnitStatus === "QUARANTINED" || claimedVerified
    ? "QUARANTINED"
    : "UNVERIFIED";
  const masked: FinancialRecord = { ...source, financialUnitStatus: status };

  for (const field of fields) {
    if (source[field] !== null && source[field] !== undefined) masked[field] = null;
  }
  return masked as T;
}

export function maskWalletFinancialData<T extends object>(wallet: T): T {
  const source = wallet as FinancialRecord;
  const masked = maskFinancialFields(wallet, WALLET_FIELDS);
  const transactions = Array.isArray(source.transactions)
    ? source.transactions.map((transaction) =>
        maskFinancialFields(transaction as FinancialRecord, WALLET_TRANSACTION_FIELDS, undefined, ["netAmount"]),
      )
    : source.transactions;
  const withdrawals = Array.isArray(source.withdrawals)
    ? source.withdrawals.map((withdrawal) =>
        maskFinancialFields(withdrawal as FinancialRecord, ["amount"]),
      )
    : source.withdrawals;
  return { ...masked, transactions, withdrawals } as T;
}

function maskInvoiceFields<T extends object>(invoice: T, forceQuarantine = false): T {
  const source = invoice as FinancialRecord;
  const invoiceForMask = forceQuarantine
    ? { ...source, financialUnitStatus: "QUARANTINED" }
    : invoice;
  const masked = maskFinancialFields(invoiceForMask as T, INVOICE_FIELDS, "currency");
  if (!source.payment || typeof source.payment !== "object") return masked;
  const payment = source.payment as FinancialRecord;
  const paymentForMask = forceQuarantine
    ? { ...payment, financialUnitStatus: "QUARANTINED" }
    : payment;
  return {
    ...masked,
    payment: maskFinancialFields(paymentForMask, ["amount"], "currency"),
  } as T;
}



export function maskJobFinancialData<T extends object>(job: T, legacyPrepayReconciliationRequired = false): T {
  const source = job as FinancialRecord;
  const jobForMask = legacyPrepayReconciliationRequired
    ? { ...source, financialUnitStatus: "QUARANTINED" }
    : job;
  const masked = maskFinancialFields(jobForMask as T, JOB_FIELDS);
  const technician = source.technician && typeof source.technician === "object"
    ? maskFinancialFields(
        legacyPrepayReconciliationRequired
          ? { ...(source.technician as FinancialRecord), financialUnitStatus: "QUARANTINED" }
          : source.technician as FinancialRecord,
        TECHNICIAN_FEE_FIELDS,
      )
    : source.technician;
  const parts = Array.isArray(source.parts)
    ? source.parts.map((part) => maskFinancialFields(
        legacyPrepayReconciliationRequired
          ? { ...(part as FinancialRecord), financialUnitStatus: "QUARANTINED" }
          : part as FinancialRecord,
        ["unitPrice"],
      ))
    : source.parts;
  const invoice = source.invoice && typeof source.invoice === "object"
    ? maskInvoiceFields(source.invoice as FinancialRecord, legacyPrepayReconciliationRequired)
    : source.invoice;
  return {
    ...masked,
    technician,
    parts,
    invoice,
    ...(legacyPrepayReconciliationRequired ? { prepayReconciliationRequired: true } : {}),
  } as T;
}

export function maskInvoiceFinancialData<T extends object>(invoice: T, legacyPrepayReconciliationRequired = false): T {
  const source = invoice as FinancialRecord;
  const masked = maskInvoiceFields(invoice, legacyPrepayReconciliationRequired);
  const job = source.job && typeof source.job === "object"
    ? maskJobFinancialData(source.job as FinancialRecord, legacyPrepayReconciliationRequired)
    : source.job;
  return { ...masked, job } as T;
}
