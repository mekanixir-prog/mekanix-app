import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { writeAuditLog } from "@/lib/admin-api";
import { readOnboardingJson, validateOnboardingImage } from "@/lib/onboarding-image";

// Allowed fields for PATCH (mass-assignment protection — S1 fix).
// Types are validated explicitly below; sanitizeInput alone only filters keys.
const VALID_ACCENTS = ["amber", "blue", "green", "red", "purple", "orange", "teal"] as const;

const auditSlide = (slide: { id: string; order: number; titleFa: string; active: boolean; accent: string; image: string | null }) => ({
  id: slide.id,
  order: slide.order,
  titleFa: slide.titleFa,
  active: slide.active,
  accent: slide.accent,
  hasImage: Boolean(slide.image),
});

function sanitizeOnboardingUpdate(body: Record<string, any>): Record<string, any> {
  const safe: Record<string, any> = {};

  // String fields — validated + truncated
  if (typeof body.titleFa === "string") safe.titleFa = body.titleFa.slice(0, 200);
  if (typeof body.subtitleFa === "string") safe.subtitleFa = body.subtitleFa.slice(0, 300);
  if (typeof body.tagFa === "string") safe.tagFa = body.tagFa.slice(0, 50);
  if (typeof body.bulletsFa === "string") safe.bulletsFa = body.bulletsFa.slice(0, 2000);
  if (typeof body.titleEn === "string") safe.titleEn = body.titleEn.slice(0, 200);
  if (typeof body.subtitleEn === "string") safe.subtitleEn = body.subtitleEn.slice(0, 300);
  if (typeof body.tagEn === "string") safe.tagEn = body.tagEn.slice(0, 50);
  if (typeof body.bulletsEn === "string") safe.bulletsEn = body.bulletsEn.slice(0, 2000);
  // Image values are validated separately with byte and file-signature checks.

  // Enum fields
  if (typeof body.accent === "string" && (VALID_ACCENTS as readonly string[]).includes(body.accent)) {
    safe.accent = body.accent;
  }

  // Numeric fields
  if (typeof body.order === "number" && Number.isSafeInteger(body.order) && body.order >= 0 && body.order <= 1_000_000) {
    safe.order = body.order;
  }

  // Boolean fields
  if (typeof body.active === "boolean") safe.active = body.active;

  return safe;
}

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!hasValidAdminCookieCsrf(req)) return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return noStoreJson({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const db = await getDbForLib();

  const before = await db.onboardingSlide.findUnique({ where: { id } });
  if (!before) return noStoreJson({ error: "Not found" }, { status: 404 });

  const parsed = await readOnboardingJson(req);
  if (!parsed.ok) return noStoreJson({ error: parsed.error }, { status: parsed.status, headers: { "Cache-Control": "no-store" } });
  const body = parsed.value;
  const { imageBase64, ...rest } = body;
  if (imageBase64 !== undefined && typeof imageBase64 !== "string") return noStoreJson({ error: "داده تصویر نامعتبر است" }, { status: 400 });

  const imageWasProvided = Object.prototype.hasOwnProperty.call(rest, "image") ||
    (typeof imageBase64 === "string" && imageBase64.length > 0);
  let validatedImage: string | undefined;
  if (imageWasProvided) {
    const candidate = typeof imageBase64 === "string" && imageBase64 ? imageBase64 : rest.image;
    const imageResult = validateOnboardingImage(candidate);
    if (!imageResult.ok) return noStoreJson({ error: imageResult.error }, { status: 400 });
    validatedImage = imageResult.value;
  }

  // S1 FIX: sanitize + validate — only whitelisted fields with correct types
  // are passed to update(). Previously, the entire request body (rest) was
  // passed directly, allowing mass-assignment of id, createdAt, etc.
  const safe = sanitizeOnboardingUpdate(rest);
  delete safe.image;
  if (validatedImage !== undefined) safe.image = validatedImage;
  if (Object.keys(safe).length === 0) {
    return noStoreJson({ error: "هیچ فیلد معتبری برای به‌روزرسانی ارسال نشده است" }, { status: 400 });
  }

  try {
    await writeAuditLog({
      session,
      action: "ATTEMPT_UPDATE_ONBOARDING_SLIDE",
      entity: "OnboardingSlide",
      entityId: id,
      before: auditSlide(before),
      after: {
        id,
        order: safe.order ?? before.order,
        titleFa: safe.titleFa ?? before.titleFa,
        active: safe.active ?? before.active,
        accent: safe.accent ?? before.accent,
        hasImage: safe.image !== undefined ? Boolean(safe.image) : Boolean(before.image),
      },
      req,
      strict: true,
    });
  } catch {
    return noStoreJson({ error: "ثبت سابقه حسابرسی ممکن نیست؛ اسلاید ویرایش نشد" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const updated = await db.onboardingSlide.update({ where: { id }, data: safe });
  await writeAuditLog({ session, action: "UPDATE_ONBOARDING_SLIDE", entity: "OnboardingSlide", entityId: id, before: auditSlide(before), after: auditSlide(updated), req });
  return noStoreJson(updated, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!hasValidAdminCookieCsrf(req)) return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return noStoreJson({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const db = await getDbForLib();

  const before = await db.onboardingSlide.findUnique({ where: { id } });
  if (!before) return noStoreJson({ error: "Not found" }, { status: 404 });
  try {
    await writeAuditLog({
      session,
      action: "ATTEMPT_DELETE_ONBOARDING_SLIDE",
      entity: "OnboardingSlide",
      entityId: id,
      before: auditSlide(before),
      req,
      strict: true,
    });
  } catch {
    return noStoreJson({ error: "ثبت سابقه حسابرسی ممکن نیست؛ اسلاید حذف نشد" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  await db.onboardingSlide.delete({ where: { id } });
  await writeAuditLog({ session, action: "DELETE_ONBOARDING_SLIDE", entity: "OnboardingSlide", entityId: id, before: auditSlide(before), req });
  return noStoreJson({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
