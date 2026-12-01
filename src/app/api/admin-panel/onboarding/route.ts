import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { writeAuditLog } from "@/lib/admin-api";
import { readOnboardingJson, validateOnboardingImage } from "@/lib/onboarding-image";

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await getAdminFromRequest(req);
  if (!session) {
    return noStoreJson(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  const db = await getDbForLib();
  const slides = await db.onboardingSlide.findMany({ orderBy: { order: "asc" } });
  return noStoreJson(slides, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  if (!hasValidAdminCookieCsrf(req)) return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return noStoreJson({ error: "Unauthorized" }, { status: 401 });
  const parsed = await readOnboardingJson(req);
  if (!parsed.ok) return noStoreJson({ error: parsed.error }, { status: parsed.status, headers: { "Cache-Control": "no-store" } });
  const body = parsed.value;
  const { image, imageBase64, titleFa, subtitleFa, tagFa, bulletsFa, titleEn, subtitleEn, tagEn, bulletsEn, accent, order, active } = body;

  if (typeof titleFa !== "string" || !titleFa.trim() || titleFa.length > 200 ||
      typeof subtitleFa !== "string" || !subtitleFa.trim() || subtitleFa.length > 300) {
    return noStoreJson({ error: "عنوان فارسی (حداکثر ۲۰۰ نویسه) و زیرعنوان (حداکثر ۳۰۰ نویسه) الزامی است" }, { status: 400 });
  }
  const textLimits: Record<string, number> = {
    tagFa: 50, bulletsFa: 2000, titleEn: 200, subtitleEn: 300, tagEn: 50, bulletsEn: 2000,
  };
  for (const [field, maxLength] of Object.entries(textLimits)) {
    const value = body[field];
    if (value !== undefined && (typeof value !== "string" || value.length > maxLength)) {
      return noStoreJson({ error: "یکی از فیلدهای متنی نامعتبر یا بیش از حد مجاز است", field }, { status: 400 });
    }
  }
  const allowedAccents = ["amber", "blue", "green", "red", "purple", "orange", "teal"];
  if (accent !== undefined && (typeof accent !== "string" || !allowedAccents.includes(accent))) {
    return noStoreJson({ error: "رنگ انتخاب‌شده نامعتبر است" }, { status: 400 });
  }
  if (order !== undefined && (typeof order !== "number" || !Number.isSafeInteger(order) || order < 0 || order > 1_000_000)) {
    return noStoreJson({ error: "ترتیب اسلاید نامعتبر است" }, { status: 400 });
  }
  if (active !== undefined && typeof active !== "boolean") {
    return noStoreJson({ error: "وضعیت فعال‌بودن اسلاید نامعتبر است" }, { status: 400 });
  }
  if (imageBase64 !== undefined && typeof imageBase64 !== "string") return noStoreJson({ error: "داده تصویر نامعتبر است" }, { status: 400 });
  const imageCandidate = typeof imageBase64 === "string" && imageBase64 ? imageBase64 : image;
  const imageResult = validateOnboardingImage(imageCandidate);
  if (!imageResult.ok) return noStoreJson({ error: imageResult.error }, { status: 400 });

  // Validated image data is stored as a data URL for D1/Workers compatibility.
  const imagePath = imageResult.value;
  const db = await getDbForLib();

  const safeTitleFa = titleFa as string;
  const safeSubtitleFa = subtitleFa as string;
  const safeTagFa = typeof tagFa === "string" ? tagFa : "";
  const safeBulletsFa = typeof bulletsFa === "string" ? bulletsFa : "[]";
  const safeTitleEn = typeof titleEn === "string" && titleEn ? titleEn : safeTitleFa;
  const safeSubtitleEn = typeof subtitleEn === "string" && subtitleEn ? subtitleEn : safeSubtitleFa;
  const safeTagEn = typeof tagEn === "string" && tagEn ? tagEn : safeTagFa;
  const safeBulletsEn = typeof bulletsEn === "string" ? bulletsEn : "[]";
  const safeAccent = typeof accent === "string" ? accent : "amber";

  const lastSlide = await db.onboardingSlide.findFirst({ orderBy: { order: "desc" }, select: { order: true } });
  const newOrder = typeof order === "number" ? order : (lastSlide?.order ?? 0) + 1;

  try {
    await writeAuditLog({
      session,
      action: "ATTEMPT_CREATE_ONBOARDING_SLIDE",
      entity: "OnboardingSlide",
      after: { order: newOrder, titleFa: safeTitleFa, active: typeof active === "boolean" ? active : true, accent: safeAccent, hasImage: Boolean(imagePath) },
      req,
      strict: true,
    });
  } catch {
    return noStoreJson({ error: "ثبت سابقه حسابرسی ممکن نیست؛ اسلاید ایجاد نشد" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const slide = await db.onboardingSlide.create({
    data: {
      order: newOrder, image: imagePath,
      titleFa: safeTitleFa, subtitleFa: safeSubtitleFa, tagFa: safeTagFa, bulletsFa: safeBulletsFa,
      titleEn: safeTitleEn, subtitleEn: safeSubtitleEn, tagEn: safeTagEn, bulletsEn: safeBulletsEn,
      accent: safeAccent,
      active: typeof active === "boolean" ? active : true,
    },
  });

  await writeAuditLog({
    session,
    action: "CREATE_ONBOARDING_SLIDE",
    entity: "OnboardingSlide",
    entityId: slide.id,
    after: { id: slide.id, order: slide.order, titleFa: slide.titleFa, active: slide.active, accent: slide.accent, hasImage: Boolean(slide.image) },
    req,
  });
  return noStoreJson(slide, { headers: { "Cache-Control": "no-store" } });
}
