import { withNoStore } from "@/lib/no-store";
import { ADMIN_USER_SELECT } from "@/lib/user-select";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { sanitizeInput, ALLOWED_FIELDS, FORBIDDEN_FIELDS } from "@/lib/auth";
import { writeAuditLog } from "@/lib/admin-api";
import { updateWithdrawalAtomically } from "@/lib/withdrawal-admin-atomic";
import { isValidIranianSheba } from "@/lib/iranian-iban";
import { isSafeStoredIrrAmount, maskFinancialFields, markFinancialRecordUnverifiedWhenFieldsChanged, TECHNICIAN_FEE_FIELDS } from "@/lib/money/financial-read-mask";

// Mass-assignment protection: define per-resource whitelists.
const RESOURCE_ALLOWED_FIELDS: Record<string, readonly string[]> = {
  // Technicians: admin can edit profile fields, but NOT server-authoritative metrics.
  technicians: ["bio", "experienceYears", "hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy", "availableNow", "responseMins", "lat", "lng", "heading", "status", "verified", "level"],
  // Customers: editable profile fields
  customers: ["company", "taxId"],
  // Service categories: full edit
  // Category basePrice is legacy/unverified; customer prices come only from the IRR rate card.
  categories: ["slug", "name", "nameFa", "icon", "order", "active"],
  // Reviews: status only (publish / unpublish / flag)
  reviews: ["status"],
  // Payments: status only (mark as REFUNDED, etc.)
  payments: ["status"],
};

// S3 FIX: valid User status values, matching the UserStatus enum in
// prisma/schema.prisma. Any other value must be rejected with 400 BEFORE
// any DB write — never cast to `any` and pass to Prisma.
const VALID_USER_STATUSES = ["ACTIVE", "SUSPENDED", "PENDING"] as const;

// Valid Payment status values, matching PaymentStatus enum.
const VALID_PAYMENT_STATUSES = ["PENDING", "SUCCEEDED", "FAILED", "REFUNDED"] as const;

// Post-mutation outcome records are best-effort: once a write has committed,
// an audit outage cannot safely be represented as though the mutation rolled back.
async function safeAudit(opts: {
  session: { adminId: string; username: string; role: string };
  action: string;
  entity: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  req?: Request;
}) {
  try {
    await writeAuditLog(opts);
  } catch (e) {
    console.error(`[audit log error] ${opts.action}`, e);
  }
}

// Sensitive admin mutations must have a durable attempt record before the
// database write. If the audit store is unavailable, the mutation fails closed.
async function requiredAuditAttempt(opts: {
  session: { adminId: string; username: string; role: string };
  action: string;
  entity: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  req?: Request;
}): Promise<boolean> {
  try {
    await writeAuditLog({ ...opts, strict: true });
    return true;
  } catch (error) {
    console.error(`[required audit attempt failed] ${opts.action}`, error);
    return false;
  }
}

async function PATCHHandler(req: Request, { params }: { params: Promise<{ resource: string; id: string }> }) {
  // Cookie-authenticated admin mutations must carry a same-origin signal.
  // Bearer-token AdminApp requests remain supported because this guard only
  // applies when the dedicated admin session cookie is present.
  if (!hasValidAdminCookieCsrf(req)) {
    return NextResponse.json({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  }

  const adminSession = await getAdminFromRequest(req);
  if (!adminSession) {
    return NextResponse.json({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  }

  const { resource, id } = await params;

  // Payment status requires the verified provider/refund and ledger lifecycle.
  // This generic CRUD endpoint cannot safely perform that reconciliation.
  if (resource === "payments") {
    return NextResponse.json(
      {
        error: "تغییر وضعیت پرداخت از این مسیر پشتیبانی نمی‌شود؛ ابتدا باید گردش بازپرداخت و تطبیق درگاه پیاده‌سازی شود",
        code: "PAYMENT_STATUS_REQUIRES_RECONCILIATION",
      },
      { status: 409 },
    );
  }

  let body: Record<string, any>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
    }
    body = parsed as Record<string, any>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Legacy category basePrice is not an editable tariff. All service prices
  // must be changed through the versioned IRR rate card endpoint.
  if (resource === "categories" && body.basePrice !== undefined) {
    return NextResponse.json(
      { error: "قیمت خدمات فقط از طریق نرخ‌نامه مرکزی ریالی مدیریت می‌شود", code: "CATEGORY_PRICE_MANAGED_BY_RATE_CARD" },
      { status: 409 },
    );
  }

  // S3 FIX: validate user.status BEFORE stripping FORBIDDEN_FIELDS.
  const requestedUserStatus = body.status;
  const requestedTechnicianVerified = body.verified;
  const requestedWithdrawalStatus = body.status;
  const requestedPaymentStatus = body.status;
  const requestedWithdrawalAdminNotes = body.adminNotes;
  const requestedWithdrawalReference = body.transactionReference;
  if (resource === "customers" && requestedUserStatus !== undefined) {
    if (
      typeof requestedUserStatus !== "string" ||
      !(VALID_USER_STATUSES as readonly string[]).includes(requestedUserStatus)
    ) {
      return NextResponse.json(
        { error: `status باید یکی از ${VALID_USER_STATUSES.join("، ")} باشد` },
        { status: 400 }
      );
    }
  }

  if (resource === "technicians" && requestedTechnicianVerified !== undefined && typeof requestedTechnicianVerified !== "boolean") {
    return NextResponse.json({ error: "وضعیت تأیید تکنسین نامعتبر است" }, { status: 400 });
  }

  // Mass-assignment: strip forbidden fields. Technician verification is the
  // only deliberate exception; it is admin-only and audited before mutation.
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_FIELDS.has(key) && !(resource === "technicians" && key === "verified")) {
      delete body[key];
    }
  }

  const db = await getDbForLib();
  let result: any = null;

  if (resource === "technicians") {
    const allowed = RESOURCE_ALLOWED_FIELDS.technicians ?? ALLOWED_FIELDS.technician;
    const safe = sanitizeInput(body, allowed);
    // Capture the exact row before any sensitive change and fail closed if
    // the record is missing or its required audit attempt cannot be persisted.
    const before = await db.technician.findUnique({ where: { id } });
    if (!before) return NextResponse.json({ error: "تکنسین پیدا نشد" }, { status: 404 });

    const feeFieldsChanged = TECHNICIAN_FEE_FIELDS.some((field) => safe[field] !== undefined);
    const verificationChanged = typeof safe.verified === "boolean" && safe.verified !== before.verified;
    if (verificationChanged && !(await requiredAuditAttempt({
      session: adminSession,
      action: "ATTEMPT_CHANGE_TECHNICIAN_VERIFICATION",
      entity: "technician",
      entityId: id,
      before: { id: before.id, verified: before.verified },
      after: { id, verified: safe.verified },
      req,
    }))) {
      return NextResponse.json(
        { error: "ثبت سابقه حسابرسی ممکن نیست؛ تغییر تأیید تکنسین انجام نشد", code: "ADMIN_AUDIT_UNAVAILABLE" },
        { status: 503 },
      );
    }
    if (feeFieldsChanged && !(await requiredAuditAttempt({
      session: adminSession,
      action: "ATTEMPT_UPDATE_TECHNICIAN_FEES",
      entity: "technician",
      entityId: id,
      before,
      after: safe,
      req,
    }))) {
      return NextResponse.json(
        { error: "ثبت سابقه حسابرسی ممکن نیست؛ تغییر نرخ تکنسین انجام نشد", code: "ADMIN_AUDIT_UNAVAILABLE" },
        { status: 503 },
      );
    }

    result = await db.technician.update({ where: { id }, data: markFinancialRecordUnverifiedWhenFieldsChanged(safe, TECHNICIAN_FEE_FIELDS) as any, include: { user: { select: ADMIN_USER_SELECT } } });
    await safeAudit({ session: adminSession, action: "UPDATE_TECHNICIAN", entity: "technician", entityId: id, before, after: result, req });
  } else if (resource === "customers") {
    // Allow direct updates to customer record (company, taxId) — but block userId
    const allowed = RESOURCE_ALLOWED_FIELDS.customers ?? ALLOWED_FIELDS.profile;
    const safe = sanitizeInput(body, allowed);

    // Mid-failure ordering: update user.status FIRST (security-critical —
    // ban/activate the user), THEN update customer profile fields. If the
    // second write fails, the user IS banned/activated (the security action
    // took effect) — the admin can retry to complete the profile update.
    if (typeof requestedUserStatus === "string") {
      const customer = await db.customer.findUnique({ where: { id }, select: { userId: true } });
      if (customer) {
        // SEC-4: snapshot the user BEFORE the status change.
        const userBefore = await db.user.findUnique({
          where: { id: customer.userId },
          select: { id: true, status: true },
        });
        if (!userBefore) {
          return NextResponse.json({ error: "حساب کاربر مرتبط با مشتری پیدا نشد" }, { status: 404 });
        }
        if (!(await requiredAuditAttempt({
          session: adminSession,
          action: "ATTEMPT_CHANGE_USER_STATUS",
          entity: "user",
          entityId: customer.userId,
          before: userBefore,
          after: { id: customer.userId, status: requestedUserStatus },
          req,
        }))) {
          return NextResponse.json(
            { error: "ثبت سابقه حسابرسی ممکن نیست؛ تغییر وضعیت کاربر انجام نشد", code: "ADMIN_AUDIT_UNAVAILABLE" },
            { status: 503 },
          );
        }
        await db.user.update({
          where: { id: customer.userId },
          data: { status: requestedUserStatus as (typeof VALID_USER_STATUSES)[number] },
        });
        await safeAudit({
          session: adminSession,
          action: "CHANGE_USER_STATUS",
          entity: "user",
          entityId: customer.userId,
          before: userBefore,
          after: { id: customer.userId, status: requestedUserStatus },
          req,
        });
      }
    }
    // SEC-4: snapshot the customer BEFORE the profile update.
    const before = await db.customer.findUnique({ where: { id } });
    result = await db.customer.update({ where: { id }, data: safe as any, include: { user: { select: ADMIN_USER_SELECT } } });
    await safeAudit({ session: adminSession, action: "UPDATE_CUSTOMER", entity: "customer", entityId: id, before, after: result, req });
  } else if (resource === "categories") {
    const allowed = RESOURCE_ALLOWED_FIELDS.categories ?? ALLOWED_FIELDS.profile;
    const safe = sanitizeInput(body, allowed);
    // SEC-4: snapshot BEFORE.
    const before = await db.serviceCategory.findUnique({ where: { id } });
    if (!before) return NextResponse.json({ error: "دسته‌بندی خدمات پیدا نشد" }, { status: 404 });
    result = await db.serviceCategory.update({ where: { id }, data: safe as any });
    await safeAudit({ session: adminSession, action: "UPDATE_CATEGORY", entity: "serviceCategory", entityId: id, before, after: result, req });
  } else if (resource === "reviews") {
    const allowed = RESOURCE_ALLOWED_FIELDS.reviews ?? ALLOWED_FIELDS.review;
    const safe = sanitizeInput(body, allowed);
    // SEC-4: snapshot BEFORE.
    const before = await db.review.findUnique({ where: { id } });
    result = await db.review.update({ where: { id }, data: safe as any });
    await safeAudit({ session: adminSession, action: "UPDATE_REVIEW", entity: "review", entityId: id, before, after: result, req });
  } else if (resource === "withdrawals") {
    const action = requestedWithdrawalStatus;
    if (!["APPROVED", "REJECTED", "PAID"].includes(action)) {
      return NextResponse.json({ error: "وضعیت عملیات برداشت نامعتبر است" }, { status: 400 });
    }
    if (action === "PAID") {
      return NextResponse.json(
        {
          error: "ثبت پرداخت برداشت تا اتصال به دفترکل، سند تسویه و تطبیق بانکی مجاز نیست",
          code: "WITHDRAWAL_LEDGER_SETTLEMENT_NOT_READY",
        },
        { status: 409 },
      );
    }
    const adminNotes = requestedWithdrawalAdminNotes === undefined ? null : requestedWithdrawalAdminNotes;
    if (adminNotes !== null && (typeof adminNotes !== "string" || adminNotes.length > 500)) {
      return NextResponse.json({ error: "یادداشت مدیر نامعتبر است" }, { status: 400 });
    }

    const before = await db.withdrawalRequest.findUnique({
      where: { id },
      select: {
        id: true, code: true, walletId: true, amount: true, financialUnitStatus: true, method: true,
        status: true, requestedAt: true, processedAt: true, reviewerId: true,
        adminNotes: true, txnId: true, shebaNumber: true,
        wallet: { select: { financialUnitStatus: true, technician: { select: { userId: true } } } },
      },
    });
    if (!before) return NextResponse.json({ error: "درخواست برداشت پیدا نشد" }, { status: 404 });

    // A currency label or environment flag cannot substitute for the
    // row-level attestation. No admin approval/refund/payout may move an
    // unverified or unsafe withdrawal amount.
    if (before.financialUnitStatus !== "VERIFIED_IRR" || !isSafeStoredIrrAmount(before.amount)) {
      return NextResponse.json(
        { error: "سوابق برداشت هنوز از نظر منشأ و واحد ریال تأیید نشده‌اند", code: "WITHDRAWAL_FINANCIAL_PROVENANCE_UNVERIFIED" },
        { status: 503 },
      );
    }
    if (before.wallet.financialUnitStatus !== "VERIFIED_IRR") {
      return NextResponse.json(
        { error: "وضعیت مالی کیف پول برای عملیات برداشت تأیید نشده است", code: "WALLET_FINANCIAL_PROVENANCE_UNVERIFIED" },
        { status: 503 },
      );
    }

    let payoutReference: string | null = null;
    if (action === "PAID") {
      payoutReference = typeof requestedWithdrawalReference === "string"
        ? requestedWithdrawalReference.trim()
        : null;
      if (!payoutReference || payoutReference.length < 3 || payoutReference.length > 128 || /[\u0000-\u001F\u007F]/.test(payoutReference)) {
        return NextResponse.json({ error: "شناسه پیگیری واقعی انتقال بانکی الزامی و نامعتبر است" }, { status: 400 });
      }
      if (before.status === "PAID") {
        if (before.txnId === payoutReference) return NextResponse.json({ ...before, idempotent: true });
        return NextResponse.json({ error: "این برداشت قبلاً با شناسه پیگیری دیگری پرداخت شده است" }, { status: 409 });
      }
      if (before.status !== "APPROVED") {
        return NextResponse.json({ error: "ابتدا باید درخواست برداشت تأیید شود" }, { status: 409 });
      }
      if (before.method !== "bank" || !isValidIranianSheba(before.shebaNumber)) {
        return NextResponse.json(
          { error: "برای ثبت پرداخت، درخواست باید دارای شبای معتبر باشد؛ شماره کارت به‌صورت امن ماسک شده است" },
          { status: 409 }
        );
      }
    }

    // Financial state transitions require a durable audit record before
    // touching the wallet/request. A degraded audit store must fail closed.
    try {
      await writeAuditLog({
        session: adminSession,
        action: `ATTEMPT_WITHDRAWAL_${action}`,
        entity: "withdrawalRequest",
        entityId: id,
        before,
        after: { requestedStatus: action, adminNotes, payoutReference },
        req,
        strict: true,
      });
    } catch {
      return NextResponse.json(
        { error: "ثبت سابقه حسابرسی ممکن نیست؛ عملیات برداشت انجام نشد", code: "WITHDRAWAL_AUDIT_UNAVAILABLE" },
        { status: 503 },
      );
    }

    const changed = await updateWithdrawalAtomically(db, {
      withdrawalId: id,
      action,
      adminId: adminSession.adminId,
      adminNotes,
      payoutReference,
      at: new Date(),
    });
    if (!changed) {
      return NextResponse.json({ error: "وضعیت درخواست تغییر کرده یا عملیات قبلاً انجام شده است" }, { status: 409 });
    }

    result = await db.withdrawalRequest.findUnique({
      where: { id },
      select: {
        id: true, code: true, walletId: true, amount: true, method: true,
        status: true, requestedAt: true, processedAt: true, reviewerId: true,
        adminNotes: true, txnId: true,
        wallet: { select: { technician: { select: { userId: true } } } },
      },
    });
    await safeAudit({
      session: adminSession,
      action: `WITHDRAWAL_${action}`,
      entity: "withdrawalRequest",
      entityId: id,
      before,
      after: result,
      req,
    });

    // Notify the technician after the financial state has committed.
    try {
      const userId = before.wallet.technician.userId;
      const message = action === "APPROVED"
        ? "درخواست برداشت شما تأیید شد و در صف پرداخت قرار گرفت."
        : action === "REJECTED"
          ? "درخواست برداشت رد شد و مبلغ به کیف پول شما بازگشت."
          : "پرداخت درخواست برداشت شما ثبت شد.";
      await db.notification.create({
        data: {
          userId,
          type: action === "PAID" ? "payout_processed" : "withdrawal_updated",
          title: action === "APPROVED" ? "درخواست برداشت تأیید شد" : action === "REJECTED" ? "مبلغ برداشت بازگشت داده شد" : "پرداخت برداشت انجام شد",
          body: message,
          category: "payment",
          link: "technician/earnings",
        },
      });
    } catch {
      // Notifications are best-effort and cannot undo a committed financial action.
    }
  } else if (resource === "payments") {
    const allowed = RESOURCE_ALLOWED_FIELDS.payments ?? ALLOWED_FIELDS.review;
    const safe = sanitizeInput(body, allowed);
    // Validate payment status if provided
    if (typeof requestedPaymentStatus === "string" && !(VALID_PAYMENT_STATUSES as readonly string[]).includes(requestedPaymentStatus)) {
      return NextResponse.json(
        { error: `status باید یکی از ${VALID_PAYMENT_STATUSES.join("، ")} باشد` },
        { status: 400 }
      );
    }
    // SEC-4: snapshot BEFORE.
    const before = await db.payment.findUnique({ where: { id } });
    if (!before) return NextResponse.json({ error: "پرداخت یافت نشد" }, { status: 404 });
    if (requestedPaymentStatus !== undefined) {
      return NextResponse.json(
        { error: "تغییر وضعیت پرداخت از ویرایش عمومی مدیر مجاز نیست؛ همهٔ انتقال‌ها باید از چرخهٔ پرداختِ دارای مدرک معتبر عبور کنند", code: "PAYMENT_STATUS_REQUIRES_VERIFIED_LIFECYCLE" },
        { status: 409 },
      );
    }
    result = await db.payment.update({ where: { id }, data: safe as any });
    await safeAudit({ session: adminSession, action: "UPDATE_PAYMENT", entity: "payment", entityId: id, before, after: result, req });
  } else {
    return NextResponse.json({ error: "Unsupported resource" }, { status: 400 });
  }
  if (resource === "technicians") result = maskFinancialFields(result, ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"]);
  if (resource === "categories") result = maskFinancialFields(result, ["basePrice"]);
  if (resource === "withdrawals") result = maskFinancialFields(result, ["amount"]);
  if (resource === "payments") result = maskFinancialFields(result, ["amount"], "currency");
  return NextResponse.json(result);
}


export const PATCH = withNoStore(PATCHHandler);
