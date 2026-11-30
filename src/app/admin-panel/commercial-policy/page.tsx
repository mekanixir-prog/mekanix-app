"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Policy = {
  schemaVersion: 1;
  version: number;
  currency: "IRR";
  displayCurrency: "TOMAN";
  effectiveAt: string;
  updatedAt: string;
  updatedBy: string;
  tax: { enabled: boolean; defaultRateBps: number; calculation: "PER_LINE"; taxableServiceCodes: string[]; exemptServiceCodes: string[]; invoiceScope: "PLATFORM_COMMISSION" | "TECHNICIAN_SERVICE" | "SEPARATE_INVOICES" };
  commission: { enabled: boolean; passengerRateBps: number; heavyRateBps: number; base: "LABOR_ONLY"; includesEmergencySurcharge: boolean; excludesParts: true; excludesDispatchAndInspection: true; excludesTax: true; excludesThirdPartyAmounts: true };
  settlement: { enabled: boolean; disputeWindowHours: number; payoutCadence: "WEEKLY" | "TWICE_MONTHLY" | "MONTHLY"; payoutDelayBusinessDays: number; holdDisputedAmountOnly: boolean; rollingReserveBps: number };
  withdrawals: { enabled: boolean; minimumIrr: number; maximumIrr: number; cadence: "WEEKLY" | "TWICE_MONTHLY" | "MONTHLY"; feeMode: "ACTUAL_PROVIDER_FEE" | "WAIVED" };
  vip: { enabled: boolean; autoRenew: boolean; refundMode: "PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS" | "PRORATED_UNUSED_DAYS" | "NO_REFUND_AFTER_ACTIVATION"; freePeriodicVisitsPerYear: number };
  discounts: { maxManualDiscountBps: number; commissionBase: "AFTER_DISCOUNT" | "BEFORE_DISCOUNT"; requireReason: true; requireAudit: true };
};

const serviceNames: Record<string, string> = {
  diagnostic: "دیاگ و عیب‌یابی", electrical: "برق و سیم‌کشی", cooling: "سیستم خنک‌کننده",
  brakes: "ترمز و تعلیق", periodic: "سرویس دوره‌ای", engine_minor: "تعمیرات جزئی موتور",
  engine_major: "تعمیرات اساسی موتور", transmission: "گیربکس", hydraulic: "هیدرولیک", undercarriage: "زیربندی و شاسی",
};
const cadenceNames = { WEEKLY: "هفتگی", TWICE_MONTHLY: "دو بار در ماه", MONTHLY: "ماهانه" };
const moneyFromIrr = (irr: number) => Math.round(irr / 10);
const irrFromToman = (toman: number) => Math.round(toman) * 10;
const fmt = (n: number) => new Intl.NumberFormat("fa-IR").format(n);

export default function CommercialPolicyPage() {
  const router = useRouter();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [history, setHistory] = useState<Policy[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [previewInput, setPreviewInput] = useState({
    assetClass: "passenger" as "passenger" | "heavy",
    serviceCode: "diagnostic",
    laborToman: 10000,
    emergencySurchargeToman: 0,
    laborDiscountToman: 0,
    taxableServiceBaseToman: 10000,
  });
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewResult, setPreviewResult] = useState<{
    mode: "PREVIEW_ONLY";
    executable: false;
    policyVersion: number;
    commission: { policyEnabled: boolean; rateBps: number; baseIrr: number; previewAmountIrr: number };
    tax: { policyEnabled: boolean; classification: "TAXABLE" | "EXEMPT" | "UNCLASSIFIED"; rateBps: number; taxableBaseIrr: number; previewAmountIrr: number };
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin-panel/commercial-policy", { credentials: "same-origin", cache: "no-store" });
      if (response.status === 401) { router.replace("/admin-panel"); return; }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "خواندن سیاست مالی ناموفق بود");
      setPolicy(data.current);
      setHistory(data.history || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "خطای دریافت اطلاعات");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  function update<K extends keyof Policy>(key: K, value: Policy[K]) {
    setPolicy((current) => current ? { ...current, [key]: value } : current);
  }

  async function save() {
    if (!policy) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin-panel/commercial-policy", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policy, expectedVersion: policy.version }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ذخیره سیاست مالی ناموفق بود");
      setPolicy(data.current);
      setHistory(data.history || []);
      setNotice("نسخه جدید سیاست مالی ذخیره شد. این تنظیمات هنوز به مسیر دریافت، محاسبه یا انتقال پول متصل نیستند.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ذخیره ناموفق بود");
    } finally {
      setSaving(false);
    }
  }

  async function runPreview() {
    setPreviewLoading(true);
    setPreviewError("");
    setPreviewResult(null);

    const enteredAmounts = [
      previewInput.laborToman,
      previewInput.emergencySurchargeToman,
      previewInput.laborDiscountToman,
      previewInput.taxableServiceBaseToman,
    ];
    if (enteredAmounts.some((amount) =>
      !Number.isSafeInteger(amount) || amount < 0 || amount > Math.floor(Number.MAX_SAFE_INTEGER / 10)
    )) {
      setPreviewError("همه مبالغ باید عدد صحیح نامنفی و در محدوده مجاز تومان باشند.");
      setPreviewLoading(false);
      return;
    }
    if (previewInput.laborDiscountToman > previewInput.laborToman) {
      setPreviewError("تخفیف دستمزد نمی‌تواند از مبلغ دستمزد بیشتر باشد.");
      setPreviewLoading(false);
      return;
    }

    try {
      const response = await fetch("/api/admin-panel/commercial-policy/preview", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: {
            assetClass: previewInput.assetClass,
            serviceCode: previewInput.serviceCode,
            laborIrr: previewInput.laborToman * 10,
            emergencySurchargeIrr: previewInput.emergencySurchargeToman * 10,
            laborDiscountIrr: previewInput.laborDiscountToman * 10,
            taxableServiceBaseIrr: previewInput.taxableServiceBaseToman * 10,
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "محاسبه پیش‌نمایش ناموفق بود");
      setPreviewResult(data);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : "محاسبه پیش‌نمایش ناموفق بود");
    } finally {
      setPreviewLoading(false);
    }
  }

  const percent = (label: string, value: number, onChange: (bps: number) => void, max = 100) => (
    <label className="block space-y-1 text-sm">
      <span className="text-muted-foreground">{label} (%)</span>
      <input type="number" min="0" max={max} step="0.1" value={value / 100}
        onChange={(e) => onChange(Math.min(max * 100, Math.max(0, Math.round((Number(e.target.value) || 0) * 100))))}
        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 focus:border-amber focus:outline-none" />
    </label>
  );

  const money = (label: string, irr: number, onChange: (value: number) => void) => (
    <label className="block space-y-1 text-sm">
      <span className="text-muted-foreground">{label} (تومان)</span>
      <input type="number" min="0" step="1000" value={moneyFromIrr(irr)}
        onChange={(e) => onChange(irrFromToman(Math.max(0, Number(e.target.value) || 0)))}
        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 focus:border-amber focus:outline-none" />
    </label>
  );

  const toggle = (label: string, checked: boolean, onChange: (value: boolean) => void) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-amber" />
      {label}
    </label>
  );

  if (loading) return <main className="grid min-h-screen place-items-center"><div className="size-8 animate-spin rounded-full border-2 border-amber border-t-transparent" /></main>;
  if (!policy) return <main dir="rtl" className="p-8"><p className="text-red-500">{error || "سیاست مالی بارگذاری نشد"}</p><a href="/admin-panel">بازگشت به پنل</a></main>;

  return (
    <main dir="rtl" className="min-h-screen bg-background p-4 text-foreground sm:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <a href="/admin-panel" className="text-sm text-amber-500 hover:underline">← بازگشت به پنل مدیریت</a>
            <h1 className="mt-2 text-2xl font-bold">سیاست‌های مالی و تسویه</h1>
            <p className="mt-1 text-sm text-muted-foreground">تمام مبالغ ورودی به تومان و ذخیره‌سازی در پایگاه داده به ریال صحیح است.</p>
          </div>
          <div className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
            <span className="text-muted-foreground">نسخه سیاست</span>
            <strong className="block text-xl">v{fmt(policy.version)}</strong>
          </div>
        </header>

        {error && <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-400">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-500">{notice}</div>}
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm leading-7">
          <b>حالت تنظیمات:</b> مقادیر زیر پیش‌فرض پیشنهادی و قابل‌ویرایش‌اند. روشن‌کردن گزینه‌ها فقط سیاست را ذخیره می‌کند؛ هیچ محاسبه مالی، مالیات‌گیری، پرداخت، برداشت یا تسویه واقعی با این صفحه فعال نمی‌شود. فعال‌سازی مسیرهای مالی به پیاده‌سازی و مجوز عملیاتی مستقل نیاز دارد.
        </div>

        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <div><h2 className="text-lg font-bold">۱. مالیات و صورتحساب</h2><p className="text-xs text-muted-foreground">نرخ پیشنهادی ۱۰٪ است؛ فقط برای اقلامی که پس از بررسی قانونی مشمول شناخته شوند.</p></div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {toggle("سیاست مالیات در تنظیمات فعال باشد", policy.tax.enabled, (v) => update("tax", { ...policy.tax, enabled: v }))}
            {percent("نرخ پیش‌فرض مالیات", policy.tax.defaultRateBps, (v) => update("tax", { ...policy.tax, defaultRateBps: v }))}
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">دامنه صورتحساب</span><select value={policy.tax.invoiceScope} onChange={(e) => update("tax", { ...policy.tax, invoiceScope: e.target.value as Policy["tax"]["invoiceScope"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5"><option value="SEPARATE_INVOICES">صورتحساب جداگانه پلتفرم و متخصص</option><option value="PLATFORM_COMMISSION">صورتحساب خدمات پلتفرم</option><option value="TECHNICIAN_SERVICE">صورتحساب خدمت متخصص</option></select></label>
          </div>
          <p className="text-xs text-muted-foreground">خدمات مشمول و معاف با کدهای داخلی ثبت می‌شوند؛ تا زمانی که طبقه‌بندی حقوقی هر خدمت تکمیل نشده، فهرست‌ها خالی می‌مانند و نباید نرخ پیش‌فرض را به همه فاکتورها تعمیم داد.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {(["taxableServiceCodes", "exemptServiceCodes"] as const).map((field) => (
              <label key={field} className="block space-y-1 text-sm">
                <span className="text-muted-foreground">{field === "taxableServiceCodes" ? "کد خدمات مشمول" : "کد خدمات معاف"} (با کاما جدا کنید)</span>
                <input value={policy.tax[field].join(", ")} onChange={(e) => update("tax", { ...policy.tax, [field]: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} placeholder="مثلاً diagnostic, electrical" className="w-full rounded-lg border border-border bg-background px-3 py-2.5" dir="ltr" />
              </label>
            ))}
          </div>
        </section>

        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <div><h2 className="text-lg font-bold">۲. کمیسیون MEKANIX</h2><p className="text-xs text-muted-foreground">پایه محاسبه فقط دستمزد است؛ نحوه اعمال تخفیف در بخش تخفیف قابل انتخاب است.</p></div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {toggle("سیاست کمیسیون در تنظیمات فعال باشد", policy.commission.enabled, (v) => update("commission", { ...policy.commission, enabled: v }))}
            {percent("کمیسیون سواری خارجی", policy.commission.passengerRateBps, (v) => update("commission", { ...policy.commission, passengerRateBps: v }), 50)}
            {percent("کمیسیون ماشین‌آلات سنگین", policy.commission.heavyRateBps, (v) => update("commission", { ...policy.commission, heavyRateBps: v }), 50)}
            {toggle("اضافه‌هزینه فوریت نیز مشمول کمیسیون باشد", policy.commission.includesEmergencySurcharge, (v) => update("commission", { ...policy.commission, includesEmergencySurcharge: v }))}
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-xs leading-6">قطعات، اعزام و بازدید، مالیات و مبالغ متعلق به اشخاص ثالث از پایه کمیسیون خارج‌اند. این قواعد در API قابل تغییر نیستند.</div>
        </section>

        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <h2 className="text-lg font-bold">۳. نگهداشت وجه و تسویه متخصص</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {toggle("سیاست تسویه در تنظیمات فعال باشد", policy.settlement.enabled, (v) => update("settlement", { ...policy.settlement, enabled: v }))}
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">مهلت ثبت اختلاف (ساعت)</span><input type="number" min="0" max="720" value={policy.settlement.disputeWindowHours} onChange={(e) => update("settlement", { ...policy.settlement, disputeWindowHours: Math.min(720, Math.max(0, Number(e.target.value) || 0)) })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5" /></label>
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">دوره تسویه</span><select value={policy.settlement.payoutCadence} onChange={(e) => update("settlement", { ...policy.settlement, payoutCadence: e.target.value as Policy["settlement"]["payoutCadence"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5">{Object.entries(cadenceNames).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label>
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">مهلت انتقال پس از بسته‌شدن دوره (روز کاری)</span><input type="number" min="0" max="30" value={policy.settlement.payoutDelayBusinessDays} onChange={(e) => update("settlement", { ...policy.settlement, payoutDelayBusinessDays: Math.min(30, Math.max(0, Number(e.target.value) || 0)) })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5" /></label>
            {percent("ذخیره احتیاطی از مطالبات (%)", policy.settlement.rollingReserveBps, (v) => update("settlement", { ...policy.settlement, rollingReserveBps: v }), 50)}
            {toggle("فقط مبلغ مورد اختلاف نگه داشته شود", policy.settlement.holdDisputedAmountOnly, (v) => update("settlement", { ...policy.settlement, holdDisputedAmountOnly: v }))}
          </div>
        </section>

        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <h2 className="text-lg font-bold">۴. برداشت از کیف پول</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {toggle("سیاست برداشت در تنظیمات فعال باشد", policy.withdrawals.enabled, (v) => update("withdrawals", { ...policy.withdrawals, enabled: v }))}
            {money("حداقل مبلغ برداشت", policy.withdrawals.minimumIrr, (v) => update("withdrawals", { ...policy.withdrawals, minimumIrr: v }))}
            {money("حداکثر مبلغ برداشت؛ صفر یعنی بدون سقف محصولی", policy.withdrawals.maximumIrr, (v) => update("withdrawals", { ...policy.withdrawals, maximumIrr: v }))}
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">دوره پردازش</span><select value={policy.withdrawals.cadence} onChange={(e) => update("withdrawals", { ...policy.withdrawals, cadence: e.target.value as Policy["withdrawals"]["cadence"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5">{Object.entries(cadenceNames).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label>
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">کارمزد برداشت</span><select value={policy.withdrawals.feeMode} onChange={(e) => update("withdrawals", { ...policy.withdrawals, feeMode: e.target.value as Policy["withdrawals"]["feeMode"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5"><option value="ACTUAL_PROVIDER_FEE">هزینه واقعی بانک یا ارائه‌دهنده</option><option value="WAIVED">بدون کارمزد برای کاربر</option></select></label>
          </div>
          <p className="text-xs text-muted-foreground">کارمزد یا برابر هزینه واقعی بانک/ارائه‌دهنده است یا برای کاربر بخشوده می‌شود؛ سقف‌های قانونی و احراز هویت مستقل همچنان لازم‌اند.</p>
        </section>

        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <h2 className="text-lg font-bold">۵. اشتراک VIP و تخفیف</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {toggle("سیاست VIP در تنظیمات فعال باشد", policy.vip.enabled, (v) => update("vip", { ...policy.vip, enabled: v }))}
            {toggle("تمدید خودکار اشتراک مجاز باشد", policy.vip.autoRenew, (v) => update("vip", { ...policy.vip, autoRenew: v }))}
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">قاعده بازپرداخت VIP</span><select value={policy.vip.refundMode} onChange={(e) => update("vip", { ...policy.vip, refundMode: e.target.value as Policy["vip"]["refundMode"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5"><option value="PRORATED_UNUSED_FULL_MONTHS_LESS_USED_VISITS">ماه‌های کامل استفاده‌نشده منهای ارزش بازدیدهای مصرف‌شده</option><option value="PRORATED_UNUSED_DAYS">محاسبه متناسب با روزهای باقی‌مانده</option><option value="NO_REFUND_AFTER_ACTIVATION">بدون بازپرداخت پس از فعال‌سازی، مشروط به قانون</option></select></label>
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">بازدید دوره‌ای رایگان در سال</span><input type="number" min="0" max="24" value={policy.vip.freePeriodicVisitsPerYear} onChange={(e) => update("vip", { ...policy.vip, freePeriodicVisitsPerYear: Math.min(24, Math.max(0, Number(e.target.value) || 0)) })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5" /></label>
            {percent("سقف تخفیف دستی", policy.discounts.maxManualDiscountBps, (v) => update("discounts", { ...policy.discounts, maxManualDiscountBps: v }), 50)}
            <label className="block space-y-1 text-sm"><span className="text-muted-foreground">مبنای کمیسیون نسبت به تخفیف</span><select value={policy.discounts.commissionBase} onChange={(e) => update("discounts", { ...policy.discounts, commissionBase: e.target.value as Policy["discounts"]["commissionBase"] })} className="w-full rounded-lg border border-border bg-background px-3 py-2.5"><option value="AFTER_DISCOUNT">دستمزد پس از تخفیف</option><option value="BEFORE_DISCOUNT">دستمزد پیش از تخفیف</option></select></label>
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-xs leading-6">قاعده تمدید و بازپرداخت از همین بخش قابل تغییر است. هر انتخاب باید پیش از فروش با قرارداد اشتراک و قوانین حمایت از مصرف‌کننده تطبیق داده شود. برای اعمال این فرمول، ارزش قراردادی هر بازدید و الزامات حقوق مصرف‌کننده باید پیش از فروش نهایی شود. تخفیف نیازمند ثبت علت و سابقه حسابرسی است.</div>
        </section>

        <section className="space-y-4 rounded-2xl border border-amber-500/30 bg-card p-5">
          <div>
            <h2 className="text-lg font-bold">۶. ماشین‌حساب آزمایشی کمیسیون و مالیات</h2>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">این محاسبه فقط از نسخه ذخیره‌شده سیاست استفاده می‌کند؛ تغییرات ذخیره‌نشده در آن لحاظ نمی‌شود. مبالغ را به تومان وارد کنید؛ محاسبه داخلی با ریال صحیح انجام می‌شود.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">نوع وسیله</span>
              <select value={previewInput.assetClass} onChange={(e) => setPreviewInput((v) => ({ ...v, assetClass: e.target.value as "passenger" | "heavy" }))} className="w-full rounded-lg border border-border bg-background px-3 py-2.5">
                <option value="passenger">سواری</option><option value="heavy">ماشین‌آلات سنگین</option>
              </select>
            </label>
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">نوع خدمت</span>
              <select value={previewInput.serviceCode} onChange={(e) => setPreviewInput((v) => ({ ...v, serviceCode: e.target.value }))} className="w-full rounded-lg border border-border bg-background px-3 py-2.5">
                {Object.entries(serviceNames).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
            {([
              ["laborToman", "دستمزد (تومان)"],
              ["emergencySurchargeToman", "اضافه‌هزینه فوریت (تومان)"],
              ["laborDiscountToman", "تخفیف تخصیص‌یافته به دستمزد (تومان)"],
              ["taxableServiceBaseToman", "مبنای مالیاتی ورودی (تومان)"],
            ] as const).map(([key, label]) => (
              <label key={key} className="block space-y-1 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <input type="number" min="0" step="1" value={previewInput[key]} onChange={(e) => setPreviewInput((v) => ({ ...v, [key]: Math.max(0, Number(e.target.value) || 0) }))} className="w-full rounded-lg border border-border bg-background px-3 py-2.5" />
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">مبنای مالیاتی را باید جداگانه و بر اساس طبقه‌بندی تأییدشده وارد کرد؛ این ابزار خودش تشخیص حقوقی مشمولیت مالیات انجام نمی‌دهد.</p>
          {previewError && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-500">{previewError}</p>}
          <button type="button" onClick={runPreview} disabled={previewLoading} className="rounded-xl border border-amber-500/50 px-5 py-2.5 text-sm font-semibold text-amber-600 hover:bg-amber-500/10 disabled:opacity-50">{previewLoading ? "در حال محاسبه…" : "محاسبه پیش‌نمایش"}</button>
          {previewResult && (
            <div role="status" className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <b>نتیجه نسخه ذخیره‌شده v{fmt(previewResult.policyVersion)}</b>
                <span className="rounded-md bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-700">فقط پیش‌نمایش · غیرقابل اجرا</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border p-3">
                  <p className="text-sm text-muted-foreground">کمیسیون پیشنهادی ({(previewResult.commission.rateBps / 100).toLocaleString("fa-IR")}٪)</p>
                  <strong className="mt-1 block text-xl">{fmt(Math.round(previewResult.commission.previewAmountIrr / 10))} تومان</strong>
                  <p className="mt-1 text-xs text-muted-foreground">پایه: {fmt(Math.round(previewResult.commission.baseIrr / 10))} تومان · {previewResult.commission.policyEnabled ? "سیاست روشن" : "سیاست خاموش؛ عدد صرفاً فرضی"}</p>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <p className="text-sm text-muted-foreground">مالیات پیشنهادی</p>
                  <strong className="mt-1 block text-xl">{fmt(Math.round(previewResult.tax.previewAmountIrr / 10))} تومان</strong>
                  <p className="mt-1 text-xs text-muted-foreground">طبقه‌بندی: {previewResult.tax.classification === "TAXABLE" ? "مشمول" : previewResult.tax.classification === "EXEMPT" ? "معاف" : "طبقه‌بندی‌نشده"} · {previewResult.tax.policyEnabled ? "سیاست روشن" : "سیاست خاموش"}</p>
                </div>
              </div>
              <p className="text-xs leading-6 text-muted-foreground">این خروجی فاکتور، مالیات قطعی، بدهی، کیف پول یا تراکنش ایجاد نمی‌کند و در هیچ مسیر پرداخت یا تسویه‌ای استفاده نمی‌شود.</p>
            </div>
          )}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">هر ذخیره نسخه جدید ایجاد می‌کند؛ ۲۰ نسخه قبلی نگهداری می‌شود.</p>
          <button onClick={save} disabled={saving} className="rounded-xl bg-amber px-6 py-3 font-semibold text-black hover:bg-amber/90 disabled:opacity-50">{saving ? "در حال ذخیره…" : "ذخیره سیاست مالی"}</button>
        </div>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="mb-3 text-lg font-bold">تاریخچه نسخه‌ها</h2>
          {history.length === 0 ? <p className="text-sm text-muted-foreground">هنوز نسخه قبلی ثبت نشده است.</p> : <div className="space-y-2">{history.map((item) => <div key={item.version} className="flex flex-wrap justify-between gap-2 rounded-lg border border-border p-3 text-sm"><b>نسخه {fmt(item.version)}</b><span className="text-muted-foreground">{new Date(item.effectiveAt).toLocaleString("fa-IR")} · {item.updatedBy}</span></div>)}</div>}
        </section>
      </div>
    </main>
  );
}
