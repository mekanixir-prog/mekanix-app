import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { sanitizeInput, ALLOWED_FIELDS, FORBIDDEN_FIELDS, getSessionFromRequest } from "@/lib/auth";
import { maskFinancialFields, markFinancialRecordUnverifiedWhenFieldsChanged, TECHNICIAN_FEE_FIELDS } from "@/lib/money/financial-read-mask";

// Public-facing technician fields — never expose sensitive data.
const PUBLIC_USER_FIELDS = {
  name: true,
  avatar: true,
} as const;

// GET /api/technicians/[id] — public profile (no auth required).
// Selects only safe fields.
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSessionFromRequest(req);
  const db = await getDbForLib();
  const tech = await db.technician.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, avatar: true, role: true, status: true } },
      specialties: true,
      certifications: true,
      serviceAreas: true,
      reviews: { include: { fromUser: { select: PUBLIC_USER_FIELDS } }, orderBy: { createdAt: "desc" }, take: 20 },
    },
  });
  if (!tech) return noStoreJson({ error: "Not found" }, { status: 404 });

  const isOwner = session?.role === "TECHNICIAN" &&
    session.userId === tech.userId &&
    tech.user.status === "ACTIVE";
  const isAdmin = session?.role === "ADMIN";
  const isPubliclyDiscoverable =
    tech.status === "ONLINE" &&
    tech.availableNow &&
    tech.verified &&
    tech.user.status === "ACTIVE" &&
    tech.user.role === "TECHNICIAN";

  // Offline profiles are hidden from the public, but an authenticated owner
  // can still open their own profile/reviews while offline.
  if (!isOwner && !isAdmin && !isPubliclyDiscoverable) {
    return noStoreJson({ error: "Not found" }, { status: 404 });
  }

  // Never expose exact technician coordinates, internal user IDs, service-area
  // coordinate pins, or private customer/job/vehicle records—even to profile owners.
  const { lat: _lat, lng: _lng, heading: _heading, userId: _userId, serviceAreas, user, ...safeTech } = tech;
  const masked = maskFinancialFields({
    ...safeTech,
    user: { name: user.name, avatar: user.avatar },
    lat: null,
    lng: null,
    serviceAreas: serviceAreas.map(({ name, radiusKm }) => ({ name, radiusKm })),
  }, ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"]);
  const { financialUnitStatus: _financialUnitStatus, ...publicTech } = masked;
  return noStoreJson(publicTech);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const { id } = await params;

  // Authorization: only the owner of this technician profile (or admin)
  if (session.role !== "ADMIN") {
    if (session.role !== "TECHNICIAN") {
      return noStoreJson({ error: "دسترسی مجاز نیست" }, { status: 403 });
    }
    const tech = await (await getDbForLib()).technician.findUnique({ where: { id }, select: { userId: true } });
    if (!tech) return noStoreJson({ error: "مکانیک یافت نشد" }, { status: 404 });
    if (tech.userId !== session.userId) {
      return noStoreJson({ error: "شما فقط می‌توانید پروفایل خودتان را ویرایش کنید" }, { status: 403 });
    }
  }

  let body: Record<string, any>;
  try {
    body = await req.json();
  } catch {
    return noStoreJson({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Availability and live location are controlled exclusively by the dedicated
  // owner-scoped /availability endpoint. Accepting these fields here would let
  // clients bypass its eligibility, GPS validation, active-job and CAS guards.
  const availabilityFields = ["availableNow", "lat", "lng", "heading"];
  if (availabilityFields.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    return noStoreJson(
      { error: "وضعیت حضور و موقعیت مکانی فقط از مسیر اختصاصی حضور قابل تغییر است", code: "USE_AVAILABILITY_ENDPOINT" },
      { status: 400 },
    );
  }

  // Defense-in-depth: strip forbidden server-authoritative fields, even for admins using this route.
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_FIELDS.has(key)) delete body[key];
  }
  // Block changes to verified, rating, reviewCount, completedJobs, level, status — these
  // are server-computed / admin-only via /api/admin/* routes.
  const BLOCKED_FOR_SELF = ["verified", "rating", "reviewCount", "completedJobs", "level", "status"];
  if (session.role !== "ADMIN") {
    for (const k of BLOCKED_FOR_SELF) {
      delete body[k];
    }
  } else {
    // Even admins editing via this route can't change these — they must use /api/admin/technicians/[id]
    for (const k of BLOCKED_FOR_SELF) {
      delete body[k];
    }
  }

  const safe = sanitizeInput(body, ALLOWED_FIELDS.technician);
  if (Object.keys(safe).length === 0) {
    return noStoreJson({ error: "هیچ فیلد قابل ویرایشی ارسال نشده" }, { status: 400 });
  }

  const updated = await (await getDbForLib()).technician.update({
    where: { id },
    data: markFinancialRecordUnverifiedWhenFieldsChanged(safe, TECHNICIAN_FEE_FIELDS) as any,
    include: {
      user: { select: PUBLIC_USER_FIELDS },
      specialties: true,
    },
  });
  return noStoreJson(maskFinancialFields(updated, ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"]));
}
