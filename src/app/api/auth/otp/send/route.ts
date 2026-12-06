import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { validateBody } from "@/lib/api-helpers";
import { rateLimitAsync, getClientId } from "@/lib/rate-limit";
import { otpSendSchema } from "@/lib/schemas";
import { generateOtpCode, hashOtpCode, hashOtpPhone } from "@/lib/otp-crypto";
import { assertSmsProviderReady, sendOtp } from "@/lib/sms-provider";
import { normalizePhoneForStorage } from "@/lib/phone-normalization";
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

function noStoreResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

function noStoreResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}


// Send an OTP code to a phone number.
// - Rate-limited per-phone (5 / 10min) AND per-IP (20 / hour).
// - The code is generated with a CSPRNG (`crypto.randomInt`) — NOT Math.random.
// - The code is stored as a keyed HMAC, so a database-only leak cannot brute-force
//   the six-digit code space without the separately managed OTP_HASH_SECRET.
// - In development, the plaintext code is returned so the UI can display it
//   for testing. In production, the plaintext is NEVER returned in the
//   response body — it must be delivered out-of-band (SMS / push) so a
//   malicious response interceptor or XSS cannot read it.
export async function POST(req: Request) {
  // Validate request body with Zod before touching any rate-limit / DB state.
  // The schema enforces phone length + character-class, so a junk payload
  // fails fast with a 400 (and Persian error) instead of consuming rate-limit
  // budget or hitting Prisma with malformed input.
  const body = await validateBody(req, otpSendSchema);
  if (!body.ok) return noStoreResponse(body.response);

  // Normalize phone: strip spaces, dashes, parentheses before storing/lookup.
  // The schema already proved the input is well-formed, so this only sanitizes
  // formatting — it can no longer reject a previously-accepted payload.
  const phone = normalizePhoneForStorage(body.data.phone);
  // Keep the provider-facing receptor format compatible with the existing SMS adapter.
  const deliveryPhone = body.data.phone.replace(/[\s\-()]/g, "");

  if (!phone || phone.length < 8) {
    // Defensive: schema should already prevent this, but keep the guard in case
    // the normalization above unexpectedly strips too much (e.g. an all-dashes input).
    return noStoreJson({ error: "شماره موبایل معتبر وارد کنید" }, { status: 400 });
  }

  // Rate limit by phone (5 per 10 min) — protects a single user from OTP spam.
  // Uses the shared D1-backed rateLimitAsync in Workers; falls back to in-memory
  // only in non-production development. See `src/lib/rate-limit.ts`.
  let phoneRateLimitKey: string;
  try {
    phoneRateLimitKey = hashOtpPhone(phone);
  } catch {
    return noStoreJson(
      { error: "سرویس احراز هویت موقتاً آماده نیست" },
      { status: 503, headers: { "Retry-After": "60" } }
    );
  }
  const phoneLimited = await rateLimitAsync(`otp-send:phone:${phoneRateLimitKey}`, 5, 10 * 60 * 1000);
  if (phoneLimited.unavailable) {
    return noStoreJson(
      { error: "سرویس محدودسازی درخواست موقتاً در دسترس نیست" },
      { status: 503, headers: { "Retry-After": "30" } }
    );
  }
  if (!phoneLimited.success) {
    return noStoreJson(
      { error: "تعداد درخواست‌های کد تأیید برای این شماره بیش از حد است" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(phoneLimited.resetMs / 1000)) } }
    );
  }

  // Rate limit by client IP (20 per hour) — protects against enumeration / abuse
  // across many phone numbers from a single attacker.
  const clientId = getClientId(req);
  const ipLimited = await rateLimitAsync(`otp-send:ip:${clientId}`, 20, 60 * 60 * 1000);
  if (ipLimited.unavailable) {
    return noStoreJson(
      { error: "سرویس محدودسازی درخواست موقتاً در دسترس نیست" },
      { status: 503, headers: { "Retry-After": "30" } }
    );
  }
  if (!ipLimited.success) {
    return noStoreJson(
      { error: "تعداد درخواست‌ها از این آدرس بیش از حد است" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(ipLimited.resetMs / 1000)) } }
    );
  }

  // Validate SMS configuration before generating or persisting an OTP.
  // Production must never fall back to console logging or return a false success.
  try {
    assertSmsProviderReady();
  } catch (error) {
    console.error("[otp/send] SMS provider is not ready:", error instanceof Error ? error.message : "configuration error");
    return noStoreJson(
      { error: "سرویس ارسال پیامک در حال حاضر آماده نیست" },
      { status: 503, headers: { "Retry-After": "60" } }
    );
  }

  // 6-digit numeric code, valid for 5 minutes.
  //
  // SECURITY: `generateOtpCode()` uses Node's CSPRNG (`crypto.randomInt`),
  // NOT `Math.random()`. An attacker who can predict `Math.random()` outputs
  // (e.g. by observing enough outputs to reconstruct the V8 PRNG state) could
  // mint valid OTP codes for any phone. CSPRNG output is unpredictable.
  const code = generateOtpCode();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  // Hash the code before persisting — see `src/lib/otp-crypto.ts`. The
  // plaintext `code` variable above is NEVER written to the DB; only its
  // HMAC-SHA256 is stored; the HMAC key is never persisted in the database.
  let codeHash: string;
  try {
    codeHash = hashOtpCode(code);
  } catch {
    return noStoreJson(
      { error: "سرویس احراز هویت موقتاً آماده نیست" },
      { status: 503, headers: { "Retry-After": "60" } }
    );
  }

  // Invalidate any previous unconsumed codes for this phone (only the newest one is valid).
  const db = await getDbForLib();
  await db.otpCode.updateMany({ where: { phone, consumed: false }, data: { consumed: true } });
  try {
    // A partial unique index guarantees at most one pending challenge per
    // canonical phone even when two requests interleave between the update
    // and insert above. The request that loses that race must not send an OTP.
    await db.otpCode.create({ data: { phone, code: codeHash, expiresAt } });
  } catch (error) {
    const value = error as { code?: string; message?: string } | null;
    const isPendingPhoneConflict =
      value?.code === "P2002" ||
      /OtpCode_one_pending_per_phone_idx|UNIQUE constraint failed: OtpCode\.phone/i.test(value?.message ?? "");
    if (isPendingPhoneConflict) {
      return noStoreJson(
        { error: "برای این شماره هم‌زمان کد دیگری ثبت شده است؛ آخرین کد پیامک‌شده را وارد کنید", code: "OTP_SEND_CONFLICT" },
        { status: 409 },
      );
    }
    throw error;
  }

  // Deliver the OTP only after provider readiness has been proven.
  // On any delivery failure, consume the newly stored hash so an undelivered
  // code cannot remain usable. Never log the phone number or plaintext OTP.
  let smsResult: Awaited<ReturnType<typeof sendOtp>>;
  try {
    smsResult = await sendOtp(deliveryPhone, code);
  } catch {
    await db.otpCode.updateMany({
      where: { phone, code: codeHash, consumed: false },
      data: { consumed: true },
    }).catch(() => undefined);
    console.error("[otp/send] SMS delivery threw; plaintext OTP and recipient were not logged");
    return noStoreJson(
      { error: "ارسال پیامک ناموفق بود؛ کمی بعد دوباره تلاش کنید" },
      { status: 503, headers: { "Retry-After": "30" } }
    );
  }

  if (!smsResult.success) {
    await db.otpCode.updateMany({
      where: { phone, code: codeHash, consumed: false },
      data: { consumed: true },
    }).catch(() => undefined);
    console.error("[otp/send] SMS delivery failed; provider details were withheld from logs");
    return noStoreJson(
      { error: "ارسال پیامک ناموفق بود؛ کمی بعد دوباره تلاش کنید" },
      { status: 502, headers: { "Retry-After": "30" } }
    );
  }

  const isProduction = process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test";
  const response: {
    ok: true;
    expiresAt: Date;
    code?: string;
    sms?: { success: boolean; error?: string };
  } = { ok: true, expiresAt };
  if (!isProduction) {
    // Dev only — the splash UI displays this so a human tester can read the code.
    response.code = code;
    // Surface SMS delivery status in dev so a misconfigured provider is visible.
    response.sms = {
      success: smsResult.success,
      error: smsResult.error,
    };
  }
  return noStoreJson(response);
}
