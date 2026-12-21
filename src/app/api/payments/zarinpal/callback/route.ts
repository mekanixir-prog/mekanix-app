import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requestFingerprint } from "@/lib/idempotency";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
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
  const providerStatus = url.searchParams.get("Status")?.trim().toUpperCase() ?? "";
  if (!orderId || !authority || orderId.length > 128 || authority.length > 128) {
    return json({ error: "پارامترهای بازگشت درگاه معتبر نیستند", code: "CALLBACK_INVALID" }, 400);
  }

  const db = await getDbForLib();
  const attempt = await db.paymentAttempt.findUnique({
    where: { orderId },
    include: { receipt: true },
  });
  if (!attempt || attempt.provider !== "ZARINPAL" || attempt.providerAuthority !== authority) {
    return json({ error: "تلاش پرداخت با این شناسه درگاه پیدا نشد", code: "ATTEMPT_NOT_FOUND" }, 404);
  }

  if (attempt.status === "VERIFIED" && attempt.receipt) {
    return json({
      ok: true,
      status: "VERIFIED",
      receiptId: attempt.receipt.id,
      alreadyRecorded: true,
      fulfillment: "NOT_APPLIED",
    });
  }

  if (providerStatus !== "OK") {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { in: ["REDIRECT_READY", "CALLBACK_RECEIVED"] } },
      data: { status: "CANCELLED", callbackReceivedAt: new Date(), failureCode: "CUSTOMER_CANCELLED" },
    });
    return json({ ok: true, status: "CANCELLED", orderId });
  }

  const callbackAt = new Date();
  const claimed = await db.paymentAttempt.updateMany({
    where: { id: attempt.id, status: "REDIRECT_READY", providerAuthority: authority },
    data: { status: "CALLBACK_RECEIVED", callbackReceivedAt: callbackAt },
  });
  if (claimed.count === 0) {
    const current = await db.paymentAttempt.findUnique({ where: { id: attempt.id }, include: { receipt: true } });
    if (current?.status === "VERIFIED" && current.receipt) {
      return json({ ok: true, status: "VERIFIED", receiptId: current.receipt.id, alreadyRecorded: true, fulfillment: "NOT_APPLIED" });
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
    const current = await db.paymentAttempt.findUnique({ where: { id: attempt.id }, include: { receipt: true } });
    if (current?.status === "VERIFIED" && current.receipt) {
      return json({ ok: true, status: "VERIFIED", receiptId: current.receipt.id, alreadyRecorded: true, fulfillment: "NOT_APPLIED" });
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
    return json({ error: "سرویس تأیید زرین‌پال موقتاً در دسترس نیست؛ پرداخت برای بررسی امن نگه داشته شد", code: "ZARINPAL_VERIFY_UNAVAILABLE" }, 503);
  }

  if (!verified.success || !verified.refId || verified.amount !== Number(attempt.amountIrr)) {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "PROVIDER_VERIFICATION_NOT_CONFIRMED" },
    });
    return json({ error: "زرین‌پال پرداخت را با مبلغ مورد انتظار تأیید نکرد؛ پرونده برای بررسی نگه داشته شد", code: "ZARINPAL_VERIFICATION_NOT_CONFIRMED" }, 409);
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
    const result = await recordZarinpalVerifiedReceiptAtomically(db, {
      orderId: attempt.orderId,
      authority,
      amountIrr: Number(attempt.amountIrr),
      providerReferenceId: verified.refId,
      verificationEvidenceHash: evidenceHash,
      verifiedAt,
    });
    return json({
      ok: true,
      status: "VERIFIED",
      orderId,
      receiptId: result.receiptId,
      alreadyRecorded: result.alreadyRecorded,
      fulfillment: "NOT_APPLIED",
      message: "رسید پرداخت تأیید و ثبت شد؛ اعمال آن روی فاکتور تا تکمیل چرخه تسویه انجام نمی‌شود.",
    });
  } catch {
    await db.paymentAttempt.updateMany({
      where: { id: attempt.id, status: "VERIFYING" },
      data: { status: "REVIEW_REQUIRED", failureCode: "VERIFIED_RECEIPT_PERSISTENCE_REQUIRES_RECONCILIATION" },
    }).catch(() => undefined);
    return json({ error: "تأیید درگاه انجام شد اما ثبت رسید کامل نشد؛ برای جلوگیری از پرداخت تکراری، تلاش را دوباره ایجاد نکنید", code: "RECEIPT_PERSISTENCE_REQUIRES_RECONCILIATION" }, 503);
  }
}
