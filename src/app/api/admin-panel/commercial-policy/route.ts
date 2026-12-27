import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest, hasValidAdminCookieCsrf } from "@/lib/admin-auth";
import { writeAuditLog } from "@/lib/admin-api";
import {
  COMMERCIAL_POLICY_KEY,
  DEFAULT_COMMERCIAL_POLICY,
  validateCommercialPolicy,
  type CommercialPolicy,
} from "@/lib/commercial-policy";

type Stored = { current: CommercialPolicy; history: CommercialPolicy[] };

function decodeStored(value: string | null | undefined): Stored {
  if (!value) return { current: DEFAULT_COMMERCIAL_POLICY, history: [] };
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("ساختار سیاست مالی نامعتبر است");
  const stored = parsed as Record<string, unknown>;
  if (!stored.current || typeof stored.current !== "object" || !Array.isArray(stored.history)) {
    throw new Error("ساختار سیاست مالی نامعتبر است");
  }
  const raw = stored.current as CommercialPolicy & Record<string, unknown>;
  if (raw.currency !== "IRR" || raw.displayCurrency !== "IRR") throw new Error("واحد سیاست تجاری جاری صریحاً IRR نیست؛ از بازبرچسب‌گذاری خودکار جلوگیری شد");
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) throw new Error("نسخه سیاست مالی نامعتبر است");
  const rawVip = raw.vip && typeof raw.vip === "object" ? raw.vip as Record<string, unknown> : {};
  const migrated = { ...DEFAULT_COMMERCIAL_POLICY, ...raw, schemaVersion: 2, vip: { ...DEFAULT_COMMERCIAL_POLICY.vip, ...rawVip } };
  const clean = validateCommercialPolicy(migrated);
  const current: CommercialPolicy = { ...clean, schemaVersion: 2, version: raw.version, currency: "IRR", displayCurrency: "IRR", effectiveAt: String(raw.effectiveAt ?? ""), updatedAt: String(raw.updatedAt ?? ""), updatedBy: String(raw.updatedBy ?? "") };
  const history = [...(raw.schemaVersion !== 2 ? [raw as CommercialPolicy] : []), ...(stored.history.slice(0, 20) as CommercialPolicy[])].slice(0, 20);
  return { current, history };
}

export async function GET(req: Request) {
  if (!await getAdminFromRequest(req)) return NextResponse.json({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  try {
    const db = await getDbForLib();
    const row = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
    return NextResponse.json(decodeStored(row?.value), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "خواندن سیاست مالی ناموفق بود" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  if (!hasValidAdminCookieCsrf(req)) return NextResponse.json({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return NextResponse.json({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  if (session.role !== "SUPER_ADMIN") return NextResponse.json({ error: "تغییر سیاست مالی فقط برای مدیر ارشد مجاز است" }, { status: 403 });

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !("policy" in body) || !("expectedVersion" in body)) {
    return NextResponse.json({ error: "سیاست مالی یا نسخه مورد انتظار ارسال نشده است" }, { status: 400 });
  }

  try {
    const expectedVersion = (body as { expectedVersion: unknown }).expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      return NextResponse.json({ error: "نسخه مورد انتظار نامعتبر است" }, { status: 400 });
    }
    const submittedPolicy = (body as { policy: unknown }).policy;
    if (!submittedPolicy || typeof submittedPolicy !== "object" || Array.isArray(submittedPolicy) ||
        (submittedPolicy as Record<string, unknown>).currency !== "IRR" ||
        (submittedPolicy as Record<string, unknown>).displayCurrency !== "IRR") {
      return NextResponse.json({ error: "سیاست تجاری ارسالی باید صریحاً با واحد IRR ثبت شده باشد" }, { status: 400 });
    }
    const clean = validateCommercialPolicy(submittedPolicy);
    const db = await getDbForLib();
    const existing = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
    const before = decodeStored(existing?.value);
    if (before.current.version !== expectedVersion) {
      return NextResponse.json({ error: "سیاست مالی هم‌زمان تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    }

    const now = new Date().toISOString();
    const current: CommercialPolicy = {
      ...clean,
      schemaVersion: 2,
      version: before.current.version + 1,
      currency: "IRR",
      displayCurrency: "IRR",
      effectiveAt: now,
      updatedAt: now,
      updatedBy: session.username || session.adminId,
    };
    const next: Stored = { current, history: [before.current, ...before.history].slice(0, 20) };

    try {
      await writeAuditLog({
        session,
        action: "ATTEMPT_UPDATE_COMMERCIAL_POLICY",
        entity: "CommercialPolicy",
        entityId: String(current.version),
        before: before.current,
        after: current,
        req,
        strict: true,
      });
    } catch {
      return NextResponse.json({ error: "ثبت سابقه حسابرسی ممکن نیست؛ سیاست مالی ذخیره نشد" }, { status: 503 });
    }

    if (existing) {
      const result = await db.platformSetting.updateMany({
        where: { key: COMMERCIAL_POLICY_KEY, value: existing.value },
        data: { value: JSON.stringify(next), description: "MEKANIX versioned commercial policy", updatedBy: session.adminId },
      });
      if (result.count !== 1) return NextResponse.json({ error: "سیاست مالی هم‌زمان تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    } else {
      try {
        await db.platformSetting.create({
          data: { key: COMMERCIAL_POLICY_KEY, value: JSON.stringify(next), description: "MEKANIX versioned commercial policy", updatedBy: session.adminId },
        });
      } catch {
        return NextResponse.json({ error: "سیاست مالی هم‌زمان ایجاد شده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
      }
    }
    return NextResponse.json(next);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "ذخیره سیاست مالی ناموفق بود" }, { status: 400 });
  }
}
