"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Clock3, ShieldAlert, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function PaymentCallbackPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center bg-background text-sm text-muted-foreground">در حال بارگذاری نتیجه پرداخت…</main>}>
      <PaymentCallbackContent />
    </Suspense>
  );
}

function PaymentCallbackContent() {
  const search = useSearchParams();
  const status = search.get("status");
  const invoiceId = search.get("invoiceId");
  const jobId = search.get("jobId");

  const backToInvoice = () => {
    const target = new URL("/", window.location.origin);
    if (jobId) target.searchParams.set("jobId", jobId);
    if (status) target.searchParams.set("paymentStatus", status);
    window.location.assign(target.toString());
  };

  const verified = status === "verified";
  const pending = status === "pending";
  const Icon = verified ? CheckCircle2 : pending ? Clock3 : ShieldAlert;

  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-10" dir="rtl">
      <section className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
        <div className={`mx-auto grid size-14 place-items-center rounded-full ${verified ? "bg-emerald-glow/10 text-emerald-glow" : "bg-amber/10 text-amber"}`}>
          <Icon className="size-7" />
        </div>

        <h1 className="mt-4 font-display text-lg font-semibold">
          {verified ? "رسید پرداخت تأیید شد" : pending ? "تأیید پرداخت در حال بررسی است" : "پرداخت نیازمند بررسی است"}
        </h1>

        <p className="mt-2 text-sm leading-7 text-muted-foreground">
          {verified
            ? "زرین‌پال پرداخت را تأیید کرده و رسید آن ثبت شده است. این به معنی ثبت تسویه نهایی فاکتور نیست؛ وضعیت مالی پس از تکمیل چرخه تسویه به‌روزرسانی می‌شود."
            : pending
              ? "پاسخ قطعی درگاه هنوز دریافت نشده است. برای جلوگیری از پرداخت تکراری، تلاش پرداخت دیگری ایجاد نکنید و کمی بعد وضعیت فاکتور را بررسی کنید."
              : "تأیید یا ثبت رسید کامل نشده است. برای جلوگیری از پرداخت تکراری، تلاش جدید ایجاد نکنید و پرونده را برای بررسی مالی پیگیری کنید."}
        </p>

        {invoiceId && (
          <p className="mt-3 break-all rounded-lg bg-muted/40 px-3 py-2 font-mono text-[11px] text-muted-foreground">
            شناسه فاکتور: {invoiceId}
          </p>
        )}

        <Button onClick={backToInvoice} className="mt-5 w-full bg-amber text-black hover:bg-amber/90">
          <ArrowLeft className="ml-2 size-4" />
          بازگشت به فاکتور
        </Button>
      </section>
    </main>
  );
}
