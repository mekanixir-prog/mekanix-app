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
  const current = stored.current as CommercialPolicy;
  const clean = validateCommercialPolicy(current);
  if (!Number.isSafeInteger(current.version) || current.version < 1) throw new Error("نسخه سیاست مالی نامعتبر است");
  return {
    current: { ...clean, schemaVersion: 1, version: current.version, currency: "IRR", displayCurrency: "TOMAN", effectiveAt: current.effectiveAt, updatedAt: current.updatedAt, updatedBy: current.updatedBy },
    history: stored.history.slice(0, 20) as CommercialPolicy[],
  };
}

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  if (!await getAdminFromRequest(req)) return noStoreJson({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  try {
    const db = await getDbForLib();
    const row = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
    return noStoreJson(decodeStored(row?.value), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return noStoreJson({ error: "خواندن سیاست مالی ناموفق بود" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  if (!hasValidAdminCookieCsrf(req)) return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  const session = await getAdminFromRequest(req);
  if (!session) return noStoreJson({ error: "احراز هویت مدیر الزامی است" }, { status: 401 });
  if (session.role !== "SUPER_ADMIN") return noStoreJson({ error: "تغییر سیاست مالی فقط برای مدیر ارشد مجاز است" }, { status: 403 });

  let body: unknown;
  try { body = await req.json(); } catch { return noStoreJson({ error: "بدنه درخواست نامعتبر است" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !("policy" in body) || !("expectedVersion" in body)) {
    return noStoreJson({ error: "سیاست مالی یا نسخه مورد انتظار ارسال نشده است" }, { status: 400 });
  }

  try {
    const expectedVersion = (body as { expectedVersion: unknown }).expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      return noStoreJson({ error: "نسخه مورد انتظار نامعتبر است" }, { status: 400 });
    }
    const clean = validateCommercialPolicy((body as { policy: unknown }).policy);
    const db = await getDbForLib();
    const existing = await db.platformSetting.findUnique({ where: { key: COMMERCIAL_POLICY_KEY } });
    const before = decodeStored(existing?.value);
    if (before.current.version !== expectedVersion) {
      return noStoreJson({ error: "سیاست مالی هم‌زمان تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    }

    const now = new Date().toISOString();
    const current: CommercialPolicy = {
      ...clean,
      schemaVersion: 1,
      version: before.current.version + 1,
      currency: "IRR",
      displayCurrency: "TOMAN",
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
      return noStoreJson({ error: "ثبت سابقه حسابرسی ممکن نیست؛ سیاست مالی ذخیره نشد" }, { status: 503 });
    }

    if (existing) {
      const result = await db.platformSetting.updateMany({
        where: { key: COMMERCIAL_POLICY_KEY, value: existing.value },
        data: { value: JSON.stringify(next), description: "MEKANIX versioned commercial policy", updatedBy: session.adminId },
      });
      if (result.count !== 1) return noStoreJson({ error: "سیاست مالی هم‌زمان تغییر کرده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
    } else {
      try {
        await db.platformSetting.create({
          data: { key: COMMERCIAL_POLICY_KEY, value: JSON.stringify(next), description: "MEKANIX versioned commercial policy", updatedBy: session.adminId },
        });
      } catch {
        return noStoreJson({ error: "سیاست مالی هم‌زمان ایجاد شده است؛ صفحه را تازه‌سازی کنید" }, { status: 409 });
      }
    }
    return noStoreJson(next);
  } catch (error) {
    return noStoreJson({ error: error instanceof Error ? error.message : "ذخیره سیاست مالی ناموفق بود" }, { status: 400 });
  }
}
