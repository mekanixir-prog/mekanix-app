"use client";
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  Receipt, Loader2, ShieldCheck, CheckCircle2, ArrowLeft, Lock, FileText, Wallet,
} from "lucide-react";
import type { DemoUser } from "@/lib/use-active-user";
import { useApp } from "@/lib/store";
import { api, type Invoice, type Job, type InvoiceBalanceSnapshot } from "@/lib/api";
import { fmtDate, fmtMoney, toPersianDigits } from "@/lib/format";
import { useT } from "@/lib/use-t";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { parseMedia } from "@/lib/format";

export function CustomerInvoice({ customer }: { customer: DemoUser }) {
  const { go, params, back } = useApp();
  const { t, isFa } = useT();
  const [job, setJob] = useState<Job | null>(null);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [balance, setBalance] = useState<InvoiceBalanceSnapshot | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [applyingAdvance, setApplyingAdvance] = useState(false);
  const [paying, setPaying] = useState(false);
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState<string | null>(null);
  const invoiceFinancialReady = invoice?.financialUnitStatus === "VERIFIED_IRR" && invoice.currency === "IRR";
  const invoicePayable = !!invoice && ["SENT", "APPROVED", "OVERDUE"].includes(invoice.status);
  const hasActivePaymentAttempt = !!balance?.activePaymentAttemptStatus;
  const money = (value: number) => {
    const amount = Number(value);
    if (!invoiceFinancialReady || !Number.isSafeInteger(amount)) return "—";
    return fmtMoney(amount, "IRR", isFa ? "fa" : "en");
  };

  useEffect(() => {
    if (!params.jobId) return;
    let active = true;
    api.getJob(params.jobId).then(async (j) => {
      if (!active) return;
      setJob(j);
      const inv = await api.getInvoice(j.id);
      if (!active) return;
      setInvoice(inv);
      if (inv) {
        setBalanceLoading(true);
        try {
          const snapshot = await api.getInvoiceBalance(inv.id);
          if (active) {
            setBalance(snapshot);
            setBalanceError(null);
          }
        } catch (error) {
          if (active) {
            setBalance(null);
            setBalanceError(error instanceof Error ? error.message : (isFa ? "مانده مالی قابل دریافت نیست" : "Invoice balance is unavailable"));
          }
        } finally {
          if (active) setBalanceLoading(false);
        }
      }
    }).catch(() => {
      if (active) toast.error(t("invoice.jobNotFound"));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [params.jobId, isFa]);

  const refreshBalance = async () => {
    if (!invoice) return;
    setBalanceLoading(true);
    try {
      const snapshot = await api.getInvoiceBalance(invoice.id);
      setBalance(snapshot);
      setBalanceError(null);
    } catch (error) {
      setBalance(null);
      setBalanceError(error instanceof Error ? error.message : (isFa ? "مانده مالی قابل دریافت نیست" : "Invoice balance is unavailable"));
    } finally {
      setBalanceLoading(false);
    }
  };

  const applyAdvance = async () => {
    if (!invoice || !balance || hasActivePaymentAttempt || balance.unappliedAdvanceIrr <= 0 || balance.amountDueIrr <= 0) return;
    setApplyingAdvance(true);
    try {
      const result = await api.applyInvoiceAdvance(invoice.id);
      setBalance(result);
      setBalanceError(null);
      toast.success(
        result.amountAppliedIrr > 0
          ? (isFa ? "پیش‌پرداخت با موفقیت به همین فاکتور اعمال شد." : "Customer advance applied to this invoice.")
          : (isFa ? "پیش‌پرداخت قابل اعمالی باقی نمانده است." : "No available advance could be applied."),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isFa ? "اعمال پیش‌پرداخت انجام نشد" : "Advance application failed"));
      await refreshBalance();
    } finally {
      setApplyingAdvance(false);
    }
  };

  const approveAndPay = async () => {
    if (!invoice) return;
    if (!invoicePayable) {
      toast.error(isFa ? "فاکتور در وضعیت قابل پرداخت نیست." : "Invoice is not in a payable state.");
      return;
    }
    if (!invoiceFinancialReady) {
      toast.error(isFa ? "واحد پول فاکتور تأیید نشده است؛ پرداخت متوقف شد." : "Invoice currency is not verified; payment is blocked.");
      return;
    }
    if (hasActivePaymentAttempt) {
      toast.error(isFa ? "یک تلاش پرداخت فعال یا نیازمند بررسی وجود دارد؛ پرداخت جدید ایجاد نکنید." : "An active or review-required payment attempt exists; do not create another payment.");
      return;
    }
    if (!balance || balance.amountDueIrr <= 0) {
      toast.error(isFa ? "مانده قابل پرداخت وجود ندارد یا وضعیت تسویه هنوز در حال بررسی است." : "No payable balance is available; settlement may still be pending.");
      return;
    }
    if (balance.unappliedAdvanceIrr > 0) {
      toast.error(isFa ? "ابتدا پیش‌پرداخت را در همین فاکتور اعمال کنید." : "Apply the available customer advance to this invoice first.");
      return;
    }
    setPaying(true);
    try {
      if (job && !job.customerApproved && job.status === "WAITING_APPROVAL") {
        const updated = await api.updateJobStatus(job.id, job.status, { customerApproved: true });
        setJob(updated);
      }
      const key = paymentIdempotencyKey ?? crypto.randomUUID();
      if (!paymentIdempotencyKey) setPaymentIdempotencyKey(key);
      const payment = await api.initiateZarinpalPayment(invoice.id, key);
      if (!payment.paymentUrl) throw new Error(isFa ? "نشانی پرداخت زرین‌پال دریافت نشد." : "Zarinpal payment URL was not returned.");
      window.location.assign(payment.paymentUrl);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isFa ? "شروع پرداخت ناموفق بود" : "Payment initiation failed"));
      setPaymentIdempotencyKey(null);
      setPaying(false);
      await refreshBalance();
    }
  };

  useEffect(() => {
    if (!invoice) return;
    const refreshWhenFocused = () => {
      api.getInvoiceBalance(invoice.id).then((snapshot) => {
        setBalance(snapshot);
        setBalanceError(null);
      }).catch((error) => {
        setBalance(null);
        setBalanceError(error instanceof Error ? error.message : (isFa ? "مانده مالی قابل دریافت نیست" : "Invoice balance is unavailable"));
      });
    };
    window.addEventListener("focus", refreshWhenFocused);
    return () => window.removeEventListener("focus", refreshWhenFocused);
  }, [invoice?.id, isFa]);

  if (loading) return <div className="grid h-64 place-items-center"><Loader2 className="size-8 animate-spin text-amber" /></div>;
  if (!job) return null;

  const parts = job.parts;
  const mediaUrls = parseMedia(job.request.mediaUrls);

  return (
    <div className="mx-auto max-w-3xl space-y-4" dir={isFa ? "rtl" : "ltr"}>
      <button onClick={back} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {t("invoice.back")}
      </button>

      {/* Invoice header */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between border-b border-border bg-gradient-to-r from-amber/10 to-transparent px-5 py-4">
          <div className="flex items-center gap-2">
            <div className="grid size-9 place-items-center rounded-lg border border-amber/30 bg-amber/10">
              <Receipt className="size-4 text-amber" />
            </div>
            <div>
              <h1 className="font-display text-base font-semibold">{t("invoice.title")}</h1>
              <p className="font-mono text-[11px] text-muted-foreground">{isFa ? toPersianDigits(invoice?.code ?? t("invoice.draft")) : (invoice?.code ?? t("invoice.draft"))} · {isFa ? toPersianDigits(job.code) : job.code}</p>
            </div>
          </div>
          {invoice && (
            <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${invoice.status === "PAID" ? "border-emerald-glow/30 bg-emerald-glow/10 text-emerald-glow" : invoice.status === "SENT" ? "border-amber/30 bg-amber/10 text-amber" : "border-border text-muted-foreground"}`}>
              {t(`invst.${invoice.status}`)}
            </span>
          )}
        </div>

        {/* Diagnosis & parts summary */}
        <div className="space-y-4 p-5">
          {job.diagnosis && (
            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("invoice.diagnosis")}</p>
              <p className="mt-1 text-sm">{job.diagnosis}</p>
            </div>
          )}

          {/* Parts */}
          {parts.length > 0 && (
            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("invoice.parts")}</p>
              <div className="mt-2 overflow-hidden rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">{t("invoice.col.item")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("invoice.col.qty")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("invoice.col.unit")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("invoice.col.total")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parts.map((p) => (
                      <tr key={p.id} className="border-t border-border">
                        <td className="px-3 py-2">
                          <span className="font-medium">{p.name}</span>
                          {p.sku && <span className="ml-2 font-mono text-[10px] text-muted-foreground">{p.sku}</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{isFa ? toPersianDigits(p.quantity) : p.quantity}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(Number(p.unitPrice))}</td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">{money(Number(p.unitPrice) * p.quantity)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Media evidence */}
          {mediaUrls.length > 0 && (
            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{t("invoice.diagnosticPhotos")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {mediaUrls.map((u, i) => <img key={i} src={u} alt="" className="size-20 rounded-lg border border-border object-cover" />)}
              </div>
            </div>
          )}
        </div>

        {/* Totals */}
        {invoice && (
          <div className="border-t border-border bg-muted/20 p-5">
            <div className="mx-auto max-w-xs space-y-1.5 text-sm">
              <Line label={t("invoice.laborFixed")} amount={Number(invoice.laborTotal)} moneyFn={money} />
              {Number(invoice.emergencyFee) > 0 && <Line label={t("invoice.emergencyFee")} amount={Number(invoice.emergencyFee)} moneyFn={money} />}
              <Line label={t("invoice.partsMaterials")} amount={Number(invoice.partsTotal)} moneyFn={money} />
              <Line label={t("invoice.travelFee")} amount={Number(invoice.travelFee)} moneyFn={money} />
              <Line label={t("invoice.inspectionFee")} amount={Number(invoice.inspectionFee)} moneyFn={money} />
              <div className="border-t border-border pt-1.5" />
              <Line label={t("invoice.subtotal")} amount={Number(invoice.subtotal)} muted moneyFn={money} />
              <Line label={t("invoice.tax", undefined).replace("{rate}", isFa ? toPersianDigits(Math.round(Number(invoice.taxRate) * 100)) : String(Math.round(Number(invoice.taxRate) * 100)))} amount={Number(invoice.taxTotal)} muted moneyFn={money} />
              {Number(invoice.discount) > 0 && <Line label={t("invoice.discount")} amount={-Number(invoice.discount)} muted tone="emerald" moneyFn={money} />}
              <div className="flex items-center justify-between border-t border-border pt-2">
                <span className="font-display text-base font-semibold">{t("invoice.total")}</span>
                <span className="font-display text-xl font-bold text-amber">{money(Number(invoice.total))}</span>
              </div>
            </div>
          </div>
        )}

        {invoice?.notes && <p className="px-5 pb-3 text-[11px] text-muted-foreground">{invoice.notes}</p>}
      </div>

      {/* Payment and verified financial balance */}
      {invoice && invoice.status !== "PAID" && (
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Lock className="size-4 text-amber" />
            <h3 className="font-display text-sm font-semibold">{isFa ? "مانده مالی و پرداخت" : "Financial balance and payment"}</h3>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {isFa ? "پرداخت فقط بر اساس مانده تأییدشده انجام می‌شود؛ مبلغ ناخالص فاکتور به‌تنهایی مبلغ قابل پرداخت نیست." : "Payment is based on the verified remaining balance, not the gross invoice total alone."}
          </p>

          {balanceLoading && <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-4 animate-spin" />{isFa ? "در حال دریافت مانده مالی…" : "Loading verified balance…"}</div>}
          {balanceError && <div role="alert" className="mt-3 rounded-lg border border-amber/30 bg-amber/5 p-3 text-xs text-muted-foreground">{balanceError}</div>}

          {hasActivePaymentAttempt && (
            <div role="alert" className="mt-3 rounded-lg border border-amber/30 bg-amber/5 p-3 text-xs text-muted-foreground">
              {balance?.activePaymentUrl
                ? (isFa ? "تلاش پرداخت قبلی آماده ادامه است؛ از همان تلاش استفاده کنید و پرداخت جدید نسازید." : "The previous payment attempt can be resumed. Continue that attempt instead of creating another.")
                : (isFa ? "یک تلاش پرداخت قبلی هنوز فعال یا در حال بررسی است. برای جلوگیری از پرداخت تکراری، تلاش جدید ایجاد نکنید." : "A previous payment attempt is still active or under review. Do not start another payment.")}
            </div>
          )}
          {balance?.activePaymentUrl && (
            <Button
              onClick={() => window.location.assign(balance.activePaymentUrl!)}
              disabled={paying || balanceLoading}
              className="mt-3 w-full bg-amber text-black hover:bg-amber/90"
            >
              <Lock className="mr-2 size-4" />
              {isFa ? "ادامه پرداخت قبلی با زرین‌پال" : "Resume previous Zarinpal payment"}
            </Button>
          )}

          {balance && (
            <div className="mt-3 rounded-lg border border-border bg-muted/20 p-3">
              <div className="space-y-2 text-sm">
                <Line label={isFa ? "مبلغ ناخالص فاکتور" : "Gross invoice amount"} amount={balance.grossAmountIrr} muted moneyFn={money} />
                <Line label={isFa ? "پرداخت‌های تأییدشده" : "Verified invoice payments"} amount={-balance.verifiedInvoicePaymentsAppliedIrr} muted moneyFn={money} />
                <Line label={isFa ? "پیش‌پرداخت اعمال‌شده" : "Advance already applied"} amount={-balance.advanceApplicationsAppliedIrr} muted moneyFn={money} />
                <div className="border-t border-border pt-2" />
                <Line label={isFa ? "مانده قابل پرداخت" : "Remaining amount due"} amount={balance.amountDueIrr} moneyFn={money} />
                {balance.unappliedAdvanceIrr > 0 && (
                  <Line label={isFa ? "پیش‌پرداخت قابل اعمال" : "Available customer advance"} amount={balance.unappliedAdvanceIrr} tone="emerald" moneyFn={money} />
                )}
              </div>
            </div>
          )}

          {!invoiceFinancialReady && <div role="alert" className="mt-3 rounded-lg border border-amber/30 bg-amber/5 p-3 text-xs text-muted-foreground">{isFa ? "این فاکتور تا زمان تأیید واحد پول قابل پرداخت نیست." : "This invoice cannot be paid until its currency provenance is verified."}</div>}
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-emerald-glow/20 bg-emerald-glow/5 p-3 text-[11px] text-muted-foreground">
            <ShieldCheck className="size-4 text-emerald-glow shrink-0" />
            {isFa ? "پرداخت از مسیر تأیید سمت سرور زرین‌پال انجام می‌شود." : "Payment uses server-side Zarinpal verification."}
          </div>

          {invoicePayable && !hasActivePaymentAttempt && balance && balance.amountDueIrr > 0 && balance.unappliedAdvanceIrr > 0 && (
            <Button onClick={applyAdvance} disabled={applyingAdvance || paying || !invoiceFinancialReady} variant="outline" className="mt-3 w-full">
              {applyingAdvance ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Wallet className="mr-2 size-4" />}
              {isFa ? "اعمال پیش‌پرداخت در این فاکتور" : "Apply customer advance to this invoice"} · {money(Math.min(balance.amountDueIrr, balance.unappliedAdvanceIrr))}
            </Button>
          )}

          {invoicePayable && !hasActivePaymentAttempt && balance && balance.amountDueIrr > 0 && balance.unappliedAdvanceIrr === 0 && (
            <Button onClick={approveAndPay} disabled={paying || balanceLoading || !invoiceFinancialReady} className="mt-3 w-full bg-amber text-black hover:bg-amber/90">
              {paying ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Lock className="mr-2 size-4" />}
              {isFa ? "پرداخت مانده با زرین‌پال" : "Pay remaining balance with Zarinpal"} · {money(balance.amountDueIrr)}
            </Button>
          )}

          {balance && balance.amountDueIrr === 0 && (
            <div className="mt-3 rounded-lg border border-amber/30 bg-amber/5 p-3 text-xs text-muted-foreground">
              {isFa ? "مانده قابل پرداخت صفر است؛ ثبت تسویه نهایی هنوز انجام نشده و فاکتور تا تأیید چرخه تسویه، پرداخت‌شده محسوب نمی‌شود." : "The payable balance is zero. Final settlement has not yet been posted, so the invoice is not marked paid."}
            </div>
          )}
        </div>
      )}

      {invoice?.status === "PAID" && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-emerald-glow/40 bg-emerald-glow/5 p-5">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-emerald-glow" />
            <h3 className="font-display text-sm font-semibold">{t("invoice.paymentComplete")}</h3>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("invoice.paidOn").replace("{amount}", money(Number(invoice.total))).replace("{date}", fmtDate(invoice.updatedAt, undefined, isFa ? "fa" : "en"))}
          </p>
          <div className="mt-3 flex gap-2">
            <Button onClick={() => go("invoice-document", { jobId: job.id })} variant="outline" className="flex-1">
              <FileText className="mr-1.5 size-4" /> {t("invoice.viewInvoiceDoc")}
            </Button>
            <Button onClick={() => go("completion", { jobId: job.id })} className="flex-1 bg-amber text-black hover:bg-amber/90">
              {t("invoice.viewSummary")}
            </Button>
          </div>
        </motion.div>
      )}
    </div>
  );
}

function Line({ label, value, amount, muted, tone, moneyFn }: { label: string; value?: string; amount: number; muted?: boolean; tone?: string; moneyFn: (n: number) => string }) {
  return (
    <div className="flex items-center justify-between">
      <span className={muted ? "text-muted-foreground" : "text-foreground"}>
        {label}{value && <span className="ml-1 text-[11px] text-muted-foreground">{value}</span>}
      </span>
      <span className={`tabular-nums ${tone === "emerald" ? "text-emerald-glow" : muted ? "text-muted-foreground" : "font-medium"}`}>
        {moneyFn(amount)}
      </span>
    </div>
  );
}
