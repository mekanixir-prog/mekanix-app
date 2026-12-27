import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requestFingerprint } from "@/lib/idempotency";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";


function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function callbackResultRedirect(url: URL, status: "verified" | "review_required" | "pending", invoiceId: string | null, jobId: string | null) {
  const target = new URL("/payment/callback", url.origin);
  target.searchParams.set("status", status);
  if (invoiceId) target.searchParams.set("invoiceId", invoiceId);
  if (jobId) target.searchParams.set("jobId", jobId);
  return NextResponse.redirect(target, {
    status: 303,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * GET /api/payments/zarinpal/callback
 * The browser redirect is an untrusted signal. Only the server-to-server
 * Zarinpal verify response can create a PaymentReceipt.
 */
export async function GET(req: Request) {
  if (!isZarinpalSandboxEnabled()) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });

  const url = new URL(req.url);
  const orderId = url.searchParams.get("orderId")?.trim() ?? "";
  const authority = url.searchParams.get("Authority")?.trim() ?? "";
  if (!orderId || !authority || orderId.length > 128 || authority.length > 128) {
    return json({ error: "پارامترهای بازگشت درگاه معتبر نیستند", code: "CALLBACK_INVALID" }, 400);
  }

  const db = await getDbForLib();
  const attempt = await db.paymentAttempt.findUnique({
    where: { orderId },
    include: {
      receipt: true,
      invoice: { select: { jobId: true } },
      billingCase: { select: { invoice: { select: { id: true, jobId: true } } } },
    },
  });
  if (!attempt || attempt.provider !== "ZARINPAL" || attempt.providerAuthority !== authority) {
    return json({ error: "تلاش پرداخت با این شناسه درگاه پیدا نشد", code: "ATTEMPT_NOT_FOUND" }, 404);
  }

  if (attempt.status === "VERIFIED" && attempt.receipt) {
    return callbackResultRedirect(url, "verified", attempt.invoiceId ?? attempt.billingCase?.invoice?.id ?? null,
      attempt.invoice?.jobId ?? attempt.billingCase?.invoice?.jobId ?? null);
  }

  // The browser-controlled Status query parameter is never authoritative.
  // Even when it says NOK, verify the persisted Authority and amount with
  // Zarinpal server-to-server before changing any financial state or releasing
  // the invoice attempt slot. A failed/unknown verification remains reviewable.

  const callbackAt = new Date();
  const claimed = await db.paymentAttempt.updateMany({
    where: { id: attempt.id, status: { in: ["REDIRECT_READY", "REVIEW_REQUIRED"] }, providerAuthority: authority },
    data: { status: "CALLBACK_RECEIVED", callbackReceivedAt: callbackAt },
  });
  if (claimed.count === 0) {
    const current = await db.paymentAttempt.findUnique({ where: { id: attempt.id }, include: {
      receipt: true,
      invoice: { select: { jobId: true } },
      billingCase: { select: { invoice: { select: { id: true, jobId: true } } } },
    } });
    if (current?.status === "VERIFIED" && current.receipt) {
      return callbackResultRedirect(url, "verified", current.invoiceId ?? current.billingCase?.invoice?.id ?? null,
        current.invoice?.jobId ?? current.billingCase?.invoice?.jobId ?? null);
    }
    if (!current || !["CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED"].includes(current.status)) {
      return json({ error: "وضعیت تلاش پرداخت برای تأیید مجاز نیست", code: "ATTEMPT_STATE_CONFLICT", status: current?.status }, 409);
    }
  }

  const verifying = await db.paymentAttempt.updateMany({
    where: { id: attempt.id, status: "CALLBACK_RECEIVED", providerAuthority: authority },
    data: { status: "VERIFYING" },
  });
  if (verifying.count === 0) {
    const current = await db.paymentAttempt.findUnique({ where: { id: attempt.id }, include: { receipt: true, invoice: { select: { jobId: true } } } });
    if (current?.status === "VERIFIED" && current.receipt) {
      return callbackResultRedirect(url, "verified", current.invoiceId ?? null, current.invoice?.jobId ?? null);
    }
    return json({ error: "تلاش پرداخت هم‌زمان در حال پردازش است", code: "ATTEMPT_VERIFY_IN_PROGRESS" }, 409);
  }

  let verified;
  try {
    const provider = getZarinpalSandboxProvider();
    verified = await provider.verify(authority, Number(attempt.amountIrr), attempt.orderId);
  } catch {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "PROVIDER_VERIFY_UNAVAILABLE" },
    });
    return callbackResultRedirect(url, "pending", attempt.invoiceId ?? null, attempt.invoice?.jobId ?? null);
  }

  if (!verified.success || !verified.refId || verified.amount !== Number(attempt.amountIrr)) {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "PROVIDER_VERIFICATION_NOT_CONFIRMED" },
    });
    return callbackResultRedirect(url, "review_required", attempt.invoiceId ?? null, attempt.invoice?.jobId ?? null);
  }

  const verifiedAt = new Date();
  const evidenceHash = await requestFingerprint({
    provider: "ZARINPAL",
    orderId: attempt.orderId,
    authority,
    providerReferenceId: verified.refId,
    amountIrr: Number(attempt.amountIrr),
    currency: "IRR",
    verifiedAt: verifiedAt.toISOString(),
  });

  try {
    await recordZarinpalVerifiedReceiptAtomically(db, {
      orderId: attempt.orderId,
      authority,
      amountIrr: Number(attempt.amountIrr),
      providerReferenceId: verified.refId,
      verificationEvidenceHash: evidenceHash,
      verifiedAt,
    });
    return callbackResultRedirect(url, "verified", attempt.invoiceId ?? null, attempt.invoice?.jobId ?? null);
  } catch {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "VERIFIED_RECEIPT_PERSISTENCE_REQUIRES_RECONCILIATION" },
    }).catch(() => undefined);
    return callbackResultRedirect(url, "review_required", attempt.invoiceId ?? null, attempt.invoice?.jobId ?? null);
  }
}
