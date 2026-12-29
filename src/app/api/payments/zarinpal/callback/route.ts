import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requestFingerprint } from "@/lib/idempotency";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";
import {
  postVerifiedZarinpalReceiptToLedger,
  postInvoiceGrossSettlementToLedger,
} from "@/lib/finance/financial-source-posting";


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

async function hasPostedReceiptToLedger(db: Awaited<ReturnType<typeof getDbForLib>>, receiptId: string): Promise<boolean> {
  try {
    const result = await postVerifiedZarinpalReceiptToLedger(db, receiptId);
    if (!result.ok) return false;

    const receipt = await db.paymentReceipt.findUnique({
      where: { id: receiptId },
      select: { invoiceId: true },
    });
    if (receipt?.invoiceId) {
      // Partial receipts are valid evidence but do not move gross value into
      // settlement clearing until all verified payments + same-case advances
      // have covered the immutable invoice total.
      const grossSettlement = await postInvoiceGrossSettlementToLedger(db, receipt.invoiceId);
      if (!grossSettlement.ok) return false;
    }
    return true;
  } catch {
    // Receipt verification is durable even when ledger posting is temporarily unavailable.
    // A duplicate callback retries both the receipt leg and (when fully covered)
    // the one-time gross settlement posting with their stable source keys.
    return false;
  }
}

function callbackForAttempt(
  url: URL,
  status: "verified" | "review_required" | "pending",
  attempt: any,
) {
  return callbackResultRedirect(
    url,
    status,
    attempt.invoiceId ?? attempt.billingCase?.invoice?.id ?? null,
    attempt.invoice?.jobId ?? attempt.billingCase?.invoice?.jobId ?? null,
  );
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
    const ledgerPosted = await hasPostedReceiptToLedger(db, attempt.receipt.id);
    return callbackForAttempt(url, ledgerPosted ? "verified" : "review_required", attempt);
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
      const ledgerPosted = await hasPostedReceiptToLedger(db, current.receipt.id);
      return callbackForAttempt(url, ledgerPosted ? "verified" : "review_required", current);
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
    const current = await db.paymentAttempt.findUnique({
      where: { id: attempt.id },
      include: {
        receipt: true,
        invoice: { select: { jobId: true } },
        billingCase: { select: { invoice: { select: { id: true, jobId: true } } } },
      },
    });
    if (current?.status === "VERIFIED" && current.receipt) {
      const ledgerPosted = await hasPostedReceiptToLedger(db, current.receipt.id);
      return callbackForAttempt(url, ledgerPosted ? "verified" : "review_required", current);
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
    return callbackForAttempt(url, "pending", attempt);
  }

  if (!verified.success || !verified.refId || verified.amount !== Number(attempt.amountIrr)) {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "PROVIDER_VERIFICATION_NOT_CONFIRMED" },
    });
    return callbackForAttempt(url, "review_required", attempt);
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

  let persistedReceipt: { receiptId: string; alreadyRecorded: boolean };
  try {
    persistedReceipt = await recordZarinpalVerifiedReceiptAtomically(db, {
      orderId: attempt.orderId,
      authority,
      amountIrr: Number(attempt.amountIrr),
      providerReferenceId: verified.refId,
      verificationEvidenceHash: evidenceHash,
      verifiedAt,
    });
  } catch {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "VERIFIED_RECEIPT_PERSISTENCE_REQUIRES_RECONCILIATION" },
    }).catch(() => undefined);
    return callbackForAttempt(url, "review_required", attempt);
  }

  const ledgerPosted = await hasPostedReceiptToLedger(db, persistedReceipt.receiptId);
  return callbackForAttempt(url, ledgerPosted ? "verified" : "review_required", attempt);
}
