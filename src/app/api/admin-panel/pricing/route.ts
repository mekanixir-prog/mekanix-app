import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { writeAuditLog } from "@/lib/admin-api";
import { DEFAULT_PRICING_RATE_CARD, PRICING_RATE_CARD_KEY, validatePricingRateCard, type PricingRateCard } from "@/lib/pricing-rate-card";

type Stored = { current: PricingRateCard; history: PricingRateCard[] };
type StoredSettingRow = { value: string } | null;

function decodeStored(row: StoredSettingRow): Stored {
  if (!row) return { current: DEFAULT_PRICING_RATE_CARD, history: [] };
  const value = JSON.parse(row.value) as Partial<Stored>;
  if (!value.current || !Array.isArray(value.history)) throw new Error("ساختار نرخ‌نامه نامعتبر است");
  const raw = value.current as PricingRateCard & Record<string, unknown>;
  if (raw.currency !== "IRR" || raw.displayCurrency !== "IRR") throw new Error("واحد نرخ‌نامه جاری صریحاً IRR نیست؛ از بازبرچسب‌گذاری خودکار جلوگیری شد");
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) throw new Error("نسخه نرخ‌نامه نامعتبر است");
  const tariffOnly: Record<string, unknown> = { ...raw };
  const legacyPolicyFields = ["tax", "commission", "vip", "discounts"];
  const needsUpgrade = raw.schemaVersion !== 2 || legacyPolicyFields.some((key) => key in tariffOnly);
  for (const key of legacyPolicyFields) delete tariffOnly[key];
  const clean = validatePricingRateCard({ ...tariffOnly, schemaVersion: 2 });
  const current: PricingRateCard = { ...clean, schemaVersion: 2, version: raw.version, currency: "IRR", displayCurrency: "IRR", effectiveAt: raw.effectiveAt, updatedAt: raw.updatedAt, updatedBy: raw.updatedBy };
  const history = [...(needsUpgrade ? [raw as PricingRateCard] : []), ...(value.history.slice(0, 20) as PricingRateCard[])].slice(0, 20);
  return { current, history };
}

async function read(db: Awaited<ReturnType<typeof getDbForLib>>): Promise<Stored> {
  const row = await db.platformSetting.findUnique({ where: { key: PRICING_RATE_CARD_KEY } });
  return decodeStored(row);
}
export async function GET(req: Request) {
  if (!await getAdminFromRequest(req)) return NextResponse.json({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  try { return NextResponse.json(await read(await getDbForLib()), { headers: { "Cache-Control": "no-store" } }); }
  catch { return NextResponse.json({ error: "خواندن نرخ‌نامه ناموفق بود" }, { status: 500 }); }
}
export async function PUT(req: Request) {
  if (!hasValidAdminCookieCsrf(req)) return NextResponse.json({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return NextResponse.json({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  if (session.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "تغییر نرخ‌نامه فقط برای مدیر ارشد مجاز است" }, { status: 403 });
  }
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !("rateCard" in body) || !("expectedVersion" in body)) return NextResponse.json({ error: "نرخ‌نامه یا نسخه مورد انتظار ارسال نشده است" }, { status: 400 });
  try {
    const expectedVersion = (body as { expectedVersion: unknown }).expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      return NextResponse.json({ error: "نسخه مورد انتظار نامعتبر است" }, { status: 400 });
    }
    const db = await getDbForLib();
    // Keep the exact row used for both version derivation and the later CAS.
    // Re-reading after audit would let a concurrent writer's new value become
    // the CAS predicate while this request still writes from an older version.
    const existingRow = await db.platformSetting.findUnique({ where: { key: PRICING_RATE_CARD_KEY } });
    const before = decodeStored(existingRow);
    if (before.current.version !== expectedVersion) {
      return NextResponse.json({ error: "نرخ‌نامه توسط مدیر دیگری تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    }
    const submittedRateCard = (body as { rateCard: unknown }).rateCard;
    if (!submittedRateCard || typeof submittedRateCard !== "object" || Array.isArray(submittedRateCard) ||
        (submittedRateCard as Record<string, unknown>).currency !== "IRR" ||
        (submittedRateCard as Record<string, unknown>).displayCurrency !== "IRR") {
      return NextResponse.json({ error: "نرخ‌نامه ارسالی باید صریحاً با واحد IRR ثبت شده باشد" }, { status: 400 });
    }
    const clean = validatePricingRateCard(submittedRateCard);
    const now = new Date().toISOString();
    const current: PricingRateCard = {
      ...clean, schemaVersion: 2, version: before.current.version + 1, currency: "IRR", displayCurrency: "IRR",
      effectiveAt: now, updatedAt: now, updatedBy: session.username || session.adminId,
    };
    const next: Stored = { current, history: [before.current, ...before.history].slice(0, 20) };
    try {
      await writeAuditLog({ session, action: "ATTEMPT_UPDATE_PRICING_RATE_CARD", entity: "PricingRateCard", entityId: String(current.version), before: before.current, after: current, req, strict: true });
    } catch {
      return NextResponse.json({ error: "ثبت سابقه حسابرسی ممکن نیست؛ نرخ‌نامه ذخیره نشد" }, { status: 503 });
    }
    if (existingRow) {
      const changed = await db.platformSetting.updateMany({
        where: { key: PRICING_RATE_CARD_KEY, value: existingRow.value },
        data: { value: JSON.stringify(next), description: "MEKANIX editable versioned IRR rate card", updatedBy: session.adminId },
      });
      if (changed.count !== 1) return NextResponse.json({ error: "نرخ‌نامه هم‌زمان توسط مدیر دیگری تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    } else {
      try {
        await db.platformSetting.create({
          data: { key: PRICING_RATE_CARD_KEY, value: JSON.stringify(next), description: "MEKANIX editable versioned IRR rate card", updatedBy: session.adminId },
        });
      } catch {
        return NextResponse.json({ error: "نرخ‌نامه هم‌زمان ایجاد شده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
      }
    }
    return NextResponse.json(next);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "ذخیره نرخ‌نامه ناموفق بود" }, { status: 400 });
  }
}
