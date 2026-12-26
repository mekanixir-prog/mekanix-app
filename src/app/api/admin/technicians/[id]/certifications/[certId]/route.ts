import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { writeAuditLog } from "@/lib/admin-api";

type CertificationRouteContext = {
  params: Promise<{ id: string; certId: string }>;
};

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function PATCH(req: Request, { params }: CertificationRouteContext) {
  if (!hasValidAdminCookieCsrf(req)) {
    return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  }

  const session = await getAdminFromRequest(req);
  if (!session) {
    return noStoreJson({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return noStoreJson({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as Record<string, unknown>).verified !== "boolean") {
    return noStoreJson({ error: "وضعیت تأیید مدرک باید بولی باشد" }, { status: 400 });
  }

  const { id: technicianId, certId } = await params;
  const requestedVerified = (body as { verified: boolean }).verified;
  const db = await getDbForLib();
  const before = await db.certification.findFirst({
    where: { id: certId, technicianId },
    select: { id: true, technicianId: true, name: true, issuer: true, year: true, verified: true },
  });
  if (!before) {
    return noStoreJson({ error: "مدرک متعلق به این تکنسین پیدا نشد" }, { status: 404 });
  }

  if (before.verified === requestedVerified) {
    return noStoreJson(before);
  }

  try {
    await writeAuditLog({
      session,
      action: "ATTEMPT_CHANGE_TECHNICIAN_CERTIFICATION_VERIFICATION",
      entity: "certification",
      entityId: certId,
      before,
      after: { ...before, verified: requestedVerified },
      req,
      strict: true,
    });
  } catch {
    return noStoreJson(
      { error: "ثبت سابقه حسابرسی ممکن نیست؛ وضعیت مدرک تغییر نکرد", code: "ADMIN_AUDIT_UNAVAILABLE" },
      { status: 503 },
    );
  }

  const changed = await db.certification.updateMany({
    where: { id: certId, technicianId, verified: before.verified },
    data: { verified: requestedVerified },
  });
  if (changed.count !== 1) {
    return noStoreJson({ error: "وضعیت مدرک هم‌زمان تغییر کرده است؛ فهرست را تازه‌سازی کنید" }, { status: 409 });
  }

  const updated = await db.certification.findFirst({
    where: { id: certId, technicianId },
    select: { id: true, technicianId: true, name: true, issuer: true, year: true, verified: true },
  });
  try {
    await writeAuditLog({
      session,
      action: "CHANGE_TECHNICIAN_CERTIFICATION_VERIFICATION",
      entity: "certification",
      entityId: certId,
      before,
      after: updated,
      req,
    });
  } catch (error) {
    console.error("[technician certification audit outcome failed]", error);
  }

  return noStoreJson(updated);
}
