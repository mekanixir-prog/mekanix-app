import { PARTICIPANT_USER_SELECT } from "@/lib/user-select";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { requireJobParticipant, getTechnicianFromSession } from "@/lib/auth";
import { areJobPartPriceSourcesVerified, areTechnicianPriceSourcesVerified, isInvoicePricingPolicyApproved } from "@/lib/money/provenance";
import { calculatePrice } from "@/lib/pricing";
import { getCommercialPolicyInvoiceSnapshot } from "@/lib/commercial-policy-invoice-snapshot";
import { estimateTravelDistanceKm, serviceCodeFromCategory } from "@/lib/job-invoice-pricing";
import { maskInvoiceMoney } from "@/lib/money/read-provenance";
import { assertAtomicInvoiceInput, type AtomicInvoiceInput } from "@/lib/job-status-atomic";

const FULL_INCLUDE = {
  job: {
    include: {
      request: { include: { customer: { include: { user: { select: PARTICIPANT_USER_SELECT } } }, vehicle: true } },
      technician: { include: { user: { select: PARTICIPANT_USER_SELECT } } },
      parts: true,
      diagnosisRecords: true,
    },
  },
  payment: true,
} as const;


// GET: returns invoice by jobId. Caller must be a participant in the job (BOLA).
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const url = new URL(req.url);
  const jobId = url.searchParams.get("jobId");
  if (!jobId) return noStoreJson(null);

  const access = await requireJobParticipant(session, jobId);
  if (access) return access;

  const db = await getDbForLib();
  const inv = await db.invoice.findUnique({ where: { jobId }, include: FULL_INCLUDE });
  return noStoreJson(inv ? maskInvoiceMoney(inv) : null);
}

// POST: only the assigned technician or an admin may issue an invoice.
// Amounts are calculated exclusively from persisted job/technician/parts data.
export async function POST(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return noStoreJson({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return noStoreJson({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
  }
  const body = rawBody as Record<string, unknown>;
  const jobId = body.jobId;
  if (typeof jobId !== "string" || !jobId.trim()) {
    return noStoreJson({ error: "jobId الزامی است" }, { status: 400 });
  }

  const access = await requireJobParticipant(session, jobId);
  if (access) return access;

  const db = await getDbForLib();
  if (session.role === "TECHNICIAN") {
    const tech = await getTechnicianFromSession(session);
    const job = await db.job.findUnique({ where: { id: jobId }, select: { technicianId: true } });
    if (!job) return noStoreJson({ error: "کار یافت نشد" }, { status: 404 });
    if (!tech || tech.id !== job.technicianId) {
      return noStoreJson(
        { error: "فقط مکانیک مسئول کار می‌تواند فاکتور صادر کند" },
        { status: 403 },
      );
    }
  } else if (session.role !== "ADMIN") {
    return noStoreJson({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }

  if (!isInvoicePricingPolicyApproved()) {
    return noStoreJson(
      { error: "سیاست نرخ‌گذاری ریالی هنوز تأیید نشده است؛ صدور فاکتور مسدود است", code: "INVOICE_PRICING_POLICY_UNAPPROVED" },
      { status: 409 },
    );
  }

  // Idempotent retry: the job-status flow may already have created this invoice.
  const existingInvoice = await db.invoice.findUnique({
    where: { jobId },
    include: FULL_INCLUDE,
  });
  if (existingInvoice) return noStoreJson(maskInvoiceMoney(existingInvoice));

  const job = await db.job.findUnique({
    where: { id: jobId },
    include: {
      parts: true,
      technician: true,
      tracking: { orderBy: { ts: "asc" }, take: 1 },
      request: { include: { vehicle: true } },
    },
  });
  if (!job) return noStoreJson({ error: "کار یافت نشد" }, { status: 404 });
  if (!areJobPartPriceSourcesVerified(job.parts)) {
    return noStoreJson(
      { error: "واحد قیمت قطعات قدیمی هنوز به ریال تطبیق داده نشده است؛ صدور فاکتور پس از تأیید سوابق قطعات فعال می‌شود", code: "JOB_PART_CURRENCY_UNVERIFIED" },
      { status: 409 },
    );
  }
  if (job.status !== "WAITING_APPROVAL" && job.status !== "COMPLETED") {
    return noStoreJson({ error: "فاکتور فقط پس از پایان عملیات تعمیر قابل صدور است" }, { status: 409 });
  }
  if (!job.technician || !Array.isArray(job.parts) || !job.request?.vehicle) {
    return noStoreJson({ error: "اطلاعات مکانیک، وسیله یا قطعات کار کامل نیست" }, { status: 409 });
  }

  if (!areTechnicianPriceSourcesVerified(job.technician)) {
    return noStoreJson(
      { error: "منشأ و واحد ریال هزینه‌های مکانیک تأیید نشده است؛ صدور فاکتور مسدود است", code: "TECHNICIAN_FEE_PROVENANCE_UNVERIFIED" },
      { status: 409 },
    );
  }

  const partsTotal = job.parts.reduce((sum, part) => {
    const unitPrice = Number(part.unitPrice);
    const quantity = Number(part.quantity);
    if (!Number.isSafeInteger(unitPrice) || unitPrice < 0 ||
        !Number.isSafeInteger(quantity) || quantity <= 0) return Number.NaN;
    const next = sum + unitPrice * quantity;
    return Number.isSafeInteger(next) ? next : Number.NaN;
  }, 0);
  if (!Number.isSafeInteger(partsTotal) || partsTotal < 0) {
    return noStoreJson({ error: "مبلغ قطعات باید ریال صحیح و تأییدشده باشد" }, { status: 409 });
  }

  const serviceCode = serviceCodeFromCategory(job.request.category);
  if (!serviceCode) {
    return noStoreJson({ error: "دسته خدمت در نرخ‌نامه تعریف نشده است؛ پیش از صدور فاکتور باید خدمت به کد تعرفه متصل شود", code: "SERVICE_RATE_MAPPING_REQUIRED" }, { status: 409 });
  }
  // Charge extra distance only when a job-scoped route origin was recorded.
  // Do not use the technician's latest GPS point at invoice time: it may be
  // at the customer site and would understate the actual dispatch distance.
  const dispatchOrigin = job.tracking[0];
  const travelDistanceKm = dispatchOrigin
    ? estimateTravelDistanceKm(
        { lat: dispatchOrigin.lat, lng: dispatchOrigin.lng },
        { lat: job.request.lat, lng: job.request.lng },
      )
    : 0;
  let pricing: Awaited<ReturnType<typeof calculatePrice>>;
  try {
    pricing = await calculatePrice({
      vehicleType: job.request.vehicle.type,
      serviceCode,
      laborHours: 1,
      partsCost: partsTotal,
      travelDistanceKm,
      isEmergency: job.request.urgency === "EMERGENCY",
    });
  } catch (error) {
    return noStoreJson(
      { error: error instanceof Error ? error.message : "محاسبه تعرفه ممکن نیست", code: "PRICING_NOT_AVAILABLE" },
      { status: 409 },
    );
  }
  const laborHours = 1;
  const laborRate = pricing.labor;
  const laborTotal = pricing.labor;
  const travelFee = pricing.travel;
  const inspectionFee = pricing.inspection;
  const emergencyFee = pricing.emergency;
  const subtotal = pricing.subtotal;
  const taxRate = pricing.taxRate;
  const taxTotal = pricing.taxTotal;
  const discount = pricing.discount;
  const total = pricing.total;

  let commercialPolicySnapshot: Awaited<ReturnType<typeof getCommercialPolicyInvoiceSnapshot>>;
  try {
    commercialPolicySnapshot = await getCommercialPolicyInvoiceSnapshot();
  } catch (error) {
    return noStoreJson({ error: error instanceof Error ? error.message : "نسخه سیاست تجاری قابل ثبت نیست", code: "COMMERCIAL_POLICY_SNAPSHOT_INVALID" }, { status: 409 });
  }

  const code = `INV-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
  const invoiceData: AtomicInvoiceInput = {
    id: crypto.randomUUID(),
    code,
    jobId,
    laborHours,
    laborRate,
    laborTotal,
    partsTotal,
    travelFee,
    inspectionFee,
    emergencyFee,
    subtotal,
    taxRate,
    taxTotal,
    discount,
    total,
    currency: "IRR",
    pricingVersion: pricing.pricingVersion,
    commercialPolicyVersion: commercialPolicySnapshot?.version ?? null,
    commercialPolicySnapshot: commercialPolicySnapshot?.snapshot ?? null,
    financialUnitStatus: "VERIFIED_IRR",
    status: "SENT",
    notes: `Fixed-fee rate card ${pricing.pricingVersion}; service ${serviceCode}; estimated technician travel ${travelDistanceKm} km. Warranty terms, if applicable, are governed by the separately approved service agreement.`,
  };
  try {
    assertAtomicInvoiceInput(invoiceData, jobId);
  } catch {
    return noStoreJson({ error: "اجزای مالی فاکتور باید مبالغ صحیح و سازگار ریالی باشند", code: "INVOICE_IRR_COMPONENTS_INVALID" }, { status: 409 });
  }

  let invoice: any;
  try {
    invoice = await db.invoice.create({
      data: invoiceData,
      include: FULL_INCLUDE,
    });
  } catch (error) {
    // A concurrent request or the job-status transition may win the unique
    // Invoice.jobId constraint. Return that committed invoice instead of 500.
    const racedInvoice = await db.invoice.findUnique({
      where: { jobId },
      include: FULL_INCLUDE,
    }).catch(() => null);
    if (racedInvoice) return noStoreJson(maskInvoiceMoney(racedInvoice));
    throw error;
  }

  // Notifications are post-commit and best-effort; a delivery failure must not
  // turn a successfully issued invoice into an apparent failed request.
  const refreshed = await db.job.findUnique({
    where: { id: jobId },
    include: {
      request: { include: { customer: { include: { user: { select: PARTICIPANT_USER_SELECT } } } } },
      technician: { include: { user: { select: PARTICIPANT_USER_SELECT } } },
    },
  });
  if (refreshed) {
    const cust = refreshed.request.customer.user;
    const tech = refreshed.technician?.user;
    try {
      await db.notification.create({
        data: {
          userId: cust.id,
          type: "invoice_issued",
          title: `Invoice ${invoice.code} issued`,
          body: `${tech?.name ?? "Mechanic"} issued an invoice. Review it to see the verified amount and payment details.`,
          category: "payment",
          link: "customer/invoice",
        },
      });
      if (tech) {
        await db.notification.create({
          data: {
            userId: tech.id,
            type: "invoice_issued",
            title: `Invoice ${invoice.code} sent to customer`,
            body: `${invoice.code} was sent to ${cust.name} for review & payment.`,
            category: "payment",
            link: "technician/earnings",
          },
        });
      }
      await db.message.create({
        data: {
          jobId: refreshed.id,
          fromUserId: tech?.id ?? cust.id,
          kind: "system",
          body: `Invoice ${invoice.code} issued. Review the invoice for its amount and payment details.`,
        },
      });
    } catch (error) {
      console.error("[invoices] invoice notification failed:", error);
    }
  }
  return noStoreJson(maskInvoiceMoney(invoice));
}
