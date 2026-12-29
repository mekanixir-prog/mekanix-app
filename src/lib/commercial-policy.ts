import { assertIrrInteger } from "@/lib/money/irr";

export const COMMERCIAL_POLICY_KEY = "mekanix.commercial-policy.v1";

export type CommercialPolicy = {
  schemaVersion: 2;
  version: number;
  currency: "IRR";
  displayCurrency: "IRR";
  effectiveAt: string;
  updatedAt: string;
  updatedBy: string;
  tax: {
    enabled: boolean;
    defaultRateBps: number;
    calculation: "PER_LINE";
    taxableServiceCodes: string[];
    exemptServiceCodes: string[];
    invoiceScope: "PLATFORM_COMMISSION" | "TECHNICIAN_SERVICE" | "SEPARATE_INVOICES";
  };
  commission: {
    enabled: boolean;
    passengerRateBps: number;
    heavyRateBps: number;
    base: "LABOR_AFTER_DISCOUNT";
    includesEmergencySurcharge: boolean;
    excludesParts: true;
    excludesDispatchAndInspection: true;
    excludesTax: true;
    excludesThirdPartyAmounts: true;
  };
  settlement: {
    enabled: boolean;
    disputeWindowHours: number;
    payoutCadence: "WEEKLY" | "TWICE_MONTHLY" | "MONTHLY";
    payoutDelayBusinessDays: number;
    holdDisputedAmountOnly: boolean;
    rollingReserveBps: number;
  };
  withdrawals: {
    enabled: boolean;
    minimumIrr: number;
    maximumIrr: number;
    cadence: "WEEKLY" | "TWICE_MONTHLY" | "MONTHLY";
    feeMode: "ACTUAL_PROVIDER_FEE";
  };
  vip: {
    enabled: boolean;
    annualPassengerPriceIrr: number;
    annualHeavyPriceIrr: number;
    freePeriodicVisitsPerYear: number;
    coversVisitAndInspection: true;
    excludesRepairsAndParts: true;
    autoRenew: false;
    refundMode: "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS";
  };
  discounts: {
    maxManualDiscountBps: number;
    commissionBase: "AFTER_DISCOUNT";
    requireReason: true;
    requireAudit: true;
  };
};

export const DEFAULT_COMMERCIAL_POLICY: CommercialPolicy = {
  schemaVersion: 2,
  version: 1,
  currency: "IRR",
  displayCurrency: "IRR",
  effectiveAt: "2026-11-29T00:00:00.000Z",
  updatedAt: "2026-11-29T00:00:00.000Z",
  updatedBy: "MEKANIX_DRAFT_DEFAULTS",
  tax: {
    enabled: false,
    defaultRateBps: 1000,
    calculation: "PER_LINE",
    taxableServiceCodes: [],
    exemptServiceCodes: [],
    invoiceScope: "SEPARATE_INVOICES",
  },
  commission: {
    enabled: false,
    passengerRateBps: 1200,
    heavyRateBps: 1000,
    base: "LABOR_AFTER_DISCOUNT",
    includesEmergencySurcharge: true,
    excludesParts: true,
    excludesDispatchAndInspection: true,
    excludesTax: true,
    excludesThirdPartyAmounts: true,
  },
  settlement: {
    enabled: false,
    disputeWindowHours: 48,
    payoutCadence: "WEEKLY",
    payoutDelayBusinessDays: 3,
    holdDisputedAmountOnly: true,
    rollingReserveBps: 0,
  },
  withdrawals: {
    enabled: false,
    minimumIrr: 1_000_000,
    maximumIrr: 0,
    cadence: "WEEKLY",
    feeMode: "ACTUAL_PROVIDER_FEE",
  },
  vip: {
    enabled: false,
    annualPassengerPriceIrr: 18_000_000,
    annualHeavyPriceIrr: 60_000_000,
    freePeriodicVisitsPerYear: 4,
    coversVisitAndInspection: true,
    excludesRepairsAndParts: true,
    autoRenew: false,
    refundMode: "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS",
  },
  discounts: {
    maxManualDiscountBps: 1000,
    commissionBase: "AFTER_DISCOUNT",
    requireReason: true,
    requireAudit: true,
  },
};

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(name + " must be an integer in the allowed range");
  }
  return value;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(name + " must be boolean");
  return value;
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > 50 || value.some((v) => typeof v !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(v))) {
    throw new TypeError(name + " must be a list of known service-code identifiers");
  }
  if (new Set(value).size !== value.length) throw new TypeError(name + " cannot contain duplicates");
  return value;
}

export function validateCommercialPolicy(value: unknown): Omit<CommercialPolicy, "schemaVersion" | "version" | "currency" | "displayCurrency" | "effectiveAt" | "updatedAt" | "updatedBy"> {
  if (!record(value) || ("currency" in value && value.currency !== "IRR") || ("displayCurrency" in value && value.displayCurrency !== "IRR") || !record(value.tax) || !record(value.commission) || !record(value.settlement) || !record(value.withdrawals) || !record(value.vip) || !record(value.discounts)) {
    throw new TypeError("ساختار سیاست مالی نامعتبر است");
  }
  const tax = value.tax;
  const commission = value.commission;
  const settlement = value.settlement;
  const withdrawals = value.withdrawals;
  const vip = value.vip;
  const discounts = value.discounts;

  if (tax.calculation !== "PER_LINE") throw new TypeError("روش محاسبه مالیات نامعتبر است");
  if (tax.invoiceScope !== "PLATFORM_COMMISSION" && tax.invoiceScope !== "TECHNICIAN_SERVICE" && tax.invoiceScope !== "SEPARATE_INVOICES") {
    throw new TypeError("دامنه فاکتور مالیاتی نامعتبر است");
  }
  if (commission.base !== "LABOR_AFTER_DISCOUNT") throw new TypeError("پایه کمیسیون باید دستمزد پس از تخفیف باشد");
  if (commission.excludesParts !== true || commission.excludesDispatchAndInspection !== true || commission.excludesTax !== true || commission.excludesThirdPartyAmounts !== true) {
    throw new TypeError("اقلام خارج از پایه کمیسیون قابل تغییر نیستند");
  }
  if (settlement.payoutCadence !== "WEEKLY" && settlement.payoutCadence !== "TWICE_MONTHLY" && settlement.payoutCadence !== "MONTHLY") {
    throw new TypeError("دوره تسویه نامعتبر است");
  }
  if (withdrawals.cadence !== "WEEKLY" && withdrawals.cadence !== "TWICE_MONTHLY" && withdrawals.cadence !== "MONTHLY") {
    throw new TypeError("دوره برداشت نامعتبر است");
  }
  if (withdrawals.feeMode !== "ACTUAL_PROVIDER_FEE") throw new TypeError("کارمزد برداشت باید بر اساس هزینه واقعی ارائه‌دهنده باشد");
  if (vip.coversVisitAndInspection !== true || vip.excludesRepairsAndParts !== true) throw new TypeError("مزایای VIP باید فقط بازدید دوره‌ای و بازرسی را پوشش دهد و تعمیر/قطعه را مستثنا کند");
  if (vip.autoRenew !== false || vip.refundMode !== "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS") {
    throw new TypeError("سیاست تمدید یا بازپرداخت VIP نامعتبر است");
  }
  if (discounts.commissionBase !== "AFTER_DISCOUNT" || discounts.requireReason !== true || discounts.requireAudit !== true) {
    throw new TypeError("قواعد حسابداری تخفیف قابل تضعیف نیستند");
  }

  const taxableServiceCodes = stringList(tax.taxableServiceCodes, "tax.taxableServiceCodes");
  const exemptServiceCodes = stringList(tax.exemptServiceCodes, "tax.exemptServiceCodes");
  if (taxableServiceCodes.some((code) => exemptServiceCodes.includes(code))) {
    throw new TypeError("یک خدمت نمی‌تواند هم‌زمان مشمول و معاف باشد");
  }

  const minimumIrr = integer(withdrawals.minimumIrr, "withdrawals.minimumIrr", 0, Number.MAX_SAFE_INTEGER);
  const maximumIrr = integer(withdrawals.maximumIrr, "withdrawals.maximumIrr", 0, Number.MAX_SAFE_INTEGER);
  if (maximumIrr > 0 && maximumIrr < minimumIrr) throw new TypeError("سقف برداشت نمی‌تواند کمتر از حداقل برداشت باشد");

  return {
    tax: {
      enabled: boolean(tax.enabled, "tax.enabled"),
      defaultRateBps: integer(tax.defaultRateBps, "tax.defaultRateBps", 0, 10000),
      calculation: "PER_LINE",
      taxableServiceCodes,
      exemptServiceCodes,
      invoiceScope: tax.invoiceScope,
    },
    commission: {
      enabled: boolean(commission.enabled, "commission.enabled"),
      passengerRateBps: integer(commission.passengerRateBps, "commission.passengerRateBps", 0, 5000),
      heavyRateBps: integer(commission.heavyRateBps, "commission.heavyRateBps", 0, 5000),
      base: "LABOR_AFTER_DISCOUNT",
      includesEmergencySurcharge: boolean(commission.includesEmergencySurcharge, "commission.includesEmergencySurcharge"),
      excludesParts: true,
      excludesDispatchAndInspection: true,
      excludesTax: true,
      excludesThirdPartyAmounts: true,
    },
    settlement: {
      enabled: boolean(settlement.enabled, "settlement.enabled"),
      disputeWindowHours: integer(settlement.disputeWindowHours, "settlement.disputeWindowHours", 0, 720),
      payoutCadence: settlement.payoutCadence,
      payoutDelayBusinessDays: integer(settlement.payoutDelayBusinessDays, "settlement.payoutDelayBusinessDays", 0, 30),
      holdDisputedAmountOnly: boolean(settlement.holdDisputedAmountOnly, "settlement.holdDisputedAmountOnly"),
      rollingReserveBps: integer(settlement.rollingReserveBps, "settlement.rollingReserveBps", 0, 5000),
    },
    withdrawals: {
      enabled: boolean(withdrawals.enabled, "withdrawals.enabled"),
      minimumIrr,
      maximumIrr,
      cadence: withdrawals.cadence,
      feeMode: "ACTUAL_PROVIDER_FEE",
    },
    vip: {
      enabled: boolean(vip.enabled, "vip.enabled"),
      annualPassengerPriceIrr: integer(vip.annualPassengerPriceIrr, "vip.annualPassengerPriceIrr", 0, Number.MAX_SAFE_INTEGER),
      annualHeavyPriceIrr: integer(vip.annualHeavyPriceIrr, "vip.annualHeavyPriceIrr", 0, Number.MAX_SAFE_INTEGER),
      freePeriodicVisitsPerYear: integer(vip.freePeriodicVisitsPerYear, "vip.freePeriodicVisitsPerYear", 0, 24),
      coversVisitAndInspection: true,
      excludesRepairsAndParts: true,
      autoRenew: false,
      refundMode: "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS",
    },
    discounts: {
      maxManualDiscountBps: integer(discounts.maxManualDiscountBps, "discounts.maxManualDiscountBps", 0, 1000),
      commissionBase: "AFTER_DISCOUNT",
      requireReason: true,
      requireAudit: true,
    },
  };
}

export async function getCommercialPolicy() {
  const { getDbForLib } = await import("@/lib/db-access");
  const db = await getDbForLib();
  const row = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
  if (!row) {
    if (process.env.NODE_ENV === "production") throw new Error("No persisted commercial policy is configured");
    return DEFAULT_COMMERCIAL_POLICY;
  }
  let stored: unknown;
  try { stored = JSON.parse(row.value); } catch { throw new Error("سیاست مالی ذخیره‌شده خراب است"); }
  if (!record(stored) || !record(stored.current)) throw new Error("ساختار سیاست مالی ذخیره‌شده نامعتبر است");
  const current = stored.current;
  if (current.currency !== "IRR" || current.displayCurrency !== "IRR") throw new Error("واحد سیاست تجاری ذخیره‌شده صریحاً IRR نیست");
  if (current.schemaVersion !== 2) throw new Error("ساختار سیاست تجاری قدیمی است؛ ابتدا آن را از پنل سیاست‌های مالی ارتقا دهید");
  const clean = validateCommercialPolicy(current);
  return {
    ...clean,
    schemaVersion: 2 as const,
    version: integer(current.version, "version", 1, 1_000_000),
    currency: "IRR" as const,
    displayCurrency: "IRR" as const,
    effectiveAt: typeof current.effectiveAt === "string" ? current.effectiveAt : "",
    updatedAt: typeof current.updatedAt === "string" ? current.updatedAt : "",
    updatedBy: typeof current.updatedBy === "string" ? current.updatedBy : "",
  };
}
