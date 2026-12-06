import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { verifyPassword, createAdminToken, ensureDefaultAdmin, isSameOriginRequest, setAdminSessionCookie } from "@/lib/admin-auth";
import { rateLimitAsync, getClientId } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/admin-api";
import { createHash } from "node:crypto";

// SEC-13: Mitigate user enumeration on admin login.
const DUMMY_HASH =
  "$2b$12$tpLZmwp/I64rrSkfS/Pjc.YRC4Gl7ZJs9.O5eret1H/OpfxNlSkFO";
const UNAUTH_MSG = "ایمیل/یوزرنیم یا پسورد اشتباه است";

// SEC-5: Rate limit admin login (5 attempts per 15 min per IP) + audit log.
const LOGIN_RATE_LIMIT = { max: 5, windowMs: 15 * 60_000 };

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return noStoreJson({ error: "درخواست از مبدأ نامعتبر است" }, { status: 403 });
  }

  const clientId = getClientId(req);
  const ipLimit = await rateLimitAsync(`admin-login:ip:${clientId}`, LOGIN_RATE_LIMIT.max, LOGIN_RATE_LIMIT.windowMs);
  if (ipLimit.unavailable) {
    return noStoreJson(
      { error: "سرویس احراز هویت موقتاً در دسترس نیست؛ لطفاً بعداً تلاش کنید" },
      { status: 503, headers: { "Retry-After": String(Math.max(1, Math.ceil(ipLimit.resetMs / 1000))) } }
    );
  }
  if (!ipLimit.success) {
    return noStoreJson(
      { error: "درخواست‌های بیش از حد — لطفاً ۱۵ دقیقه دیگر تلاش کنید" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(ipLimit.resetMs / 1000))) } }
    );
  }

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return noStoreJson({ error: "درخواست نامعتبر است" }, { status: 400 });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return noStoreJson({ error: "درخواست نامعتبر است" }, { status: 400 });
  }
  const { emailOrUsername, password } = parsed as Record<string, unknown>;
  if (
    typeof emailOrUsername !== "string" || !emailOrUsername.trim() ||
    emailOrUsername.length > 254 ||
    typeof password !== "string" || !password || password.length > 128
  ) {
    return noStoreJson({ error: "ایمیل/یوزرنیم و پسورد الزامی است" }, { status: 400 });
  }
  const identifier = emailOrUsername.trim();
  const accountKey = createHash("sha256").update(identifier.toLowerCase()).digest("hex");
  const accountLimit = await rateLimitAsync(`admin-login:account:${accountKey}`, LOGIN_RATE_LIMIT.max, LOGIN_RATE_LIMIT.windowMs);
  if (accountLimit.unavailable) {
    return noStoreJson(
      { error: "سرویس احراز هویت موقتاً در دسترس نیست؛ لطفاً بعداً تلاش کنید" },
      { status: 503, headers: { "Retry-After": String(Math.max(1, Math.ceil(accountLimit.resetMs / 1000))) } }
    );
  }
  if (!accountLimit.success) {
    return noStoreJson(
      { error: "درخواست‌های بیش از حد — لطفاً ۱۵ دقیقه دیگر تلاش کنید" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(accountLimit.resetMs / 1000))) } }
    );
  }

  await ensureDefaultAdmin();
  const db = await getDbForLib();
  const admin = await db.adminUser.findFirst({
    where: { OR: [{ email: identifier.toLowerCase() }, { username: identifier }] },
  });

  const ok = admin
    ? await verifyPassword(password, admin.passwordHash)
    : await verifyPassword(password, DUMMY_HASH);

  if (!admin || !ok) {
    try {
      await writeAuditLog({
        session: admin
          ? { adminId: admin.id, username: admin.username, role: admin.role }
          : { adminId: "unknown", username: identifier, role: "unknown" },
        action: "FAILED_ADMIN_LOGIN",
        entity: "AdminUser",
        entityId: admin?.id,
        after: { accountHash: accountKey, reason: admin ? "wrong_password" : "user_not_found" },
        req,
      });
    } catch (e) {
      console.error("[audit log error] FAILED_ADMIN_LOGIN", e);
    }
    return noStoreJson({ error: UNAUTH_MSG }, { status: 401 });
  }

  await db.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
  const token = await createAdminToken({
    adminId: admin.id,
    username: admin.username,
    role: admin.role,
    sessionVersion: admin.sessionVersion ?? 0,
  });

  try {
    await writeAuditLog({
      session: { adminId: admin.id, username: admin.username, role: admin.role },
      action: "ADMIN_LOGIN_SUCCESS",
      entity: "AdminUser",
      entityId: admin.id,
      after: { username: admin.username, at: new Date().toISOString() },
      req,
    });
  } catch (e) {
    console.error("[audit log error] ADMIN_LOGIN_SUCCESS", e);
  }

  const response = noStoreJson({
    admin: { id: admin.id, username: admin.username, name: admin.name, email: admin.email, role: admin.role },
  });
  setAdminSessionCookie(response, token, req);
  return response;
}
