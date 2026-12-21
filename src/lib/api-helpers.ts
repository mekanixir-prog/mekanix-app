// MEKANIX — API Helpers for auth + rate limiting + validation
import { NextResponse } from "next/server";
import { getSessionFromRequest, type Session } from "./auth";
import { rateLimit, rateLimitAsync, getClientId } from "./rate-limit";

// Helper: extract + verify session from request. Returns 401 if not authenticated.
//
// Applies the default API rate limit (60 req/min per client) via the shared
// D1/SQLite/PostgreSQL-backed atomic counter. A production store outage must
// return 503 before session lookup; it must never fall back to isolate memory.
export function noStoreResponse<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export function noStoreJson(body: unknown, init?: ResponseInit): NextResponse {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function requireAuth(req: Request): Promise<Session | NextResponse> {
  const clientId = getClientId(req);
  const rl = await rateLimitAsync(`api:${clientId}`, 60, 60_000); // 60 req/min
  if (rl.unavailable) {
    return noStoreJson(
      { error: "سرویس محدودسازی درخواست موقتاً در دسترس نیست" },
      { status: 503, headers: { "Retry-After": String(Math.max(1, Math.ceil(rl.resetMs / 1000))) } }
    );
  }
  if (!rl.success) {
    return noStoreJson(
      { error: "درخواست‌های بیش از حد — لطفاً کمی صبر کنید" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rl.resetMs / 1000)) } }
    );
  }

  const session = await getSessionFromRequest(req);
  if (!session) {
    return noStoreJson({ error: "احراز هویت نشده — لطفاً وارد شوید" }, { status: 401 });
  }
  return session;
}

// Helper: rate limit by phone (for OTP endpoints). Returns 429 if exceeded.
//
// DEPRECATED: This synchronous helper wraps the process-local in-memory
// `rateLimit()` and is not a production security boundary. No internal API
// route calls it; new code must use `rateLimitAsync()` and handle unavailable.
export function checkRateLimit(req: Request, key: string, max: number, windowMs: number): NextResponse | null {
  const clientId = getClientId(req);
  const rl = rateLimit(`${key}:${clientId}`, max, windowMs);
  if (!rl.success) {
    return noStoreJson(
      { error: "درخواست‌های بیش از حد، بعداً دوباره تلاش کنید" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rl.resetMs / 1000)) } }
    );
  }
  return null;
}

export async function validateBody<T>(
  req: Request,
  schema: import("zod").ZodSchema<T>,
  maxBytes = 64 * 1024,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const declaredLength = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { ok: false, response: noStoreJson({ error: "Request body too large" }, { status: 413 }) };
  }

  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Cancellation is best-effort after the request has been rejected.
          }
          return { ok: false, response: noStoreJson({ error: "Request body too large" }, { status: 413 }) };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false, response: noStoreJson({ error: "Invalid JSON body" }, { status: 400 }) };
  } finally {
    reader?.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return { ok: false, response: noStoreJson({ error: "Invalid JSON body" }, { status: 400 }) };
  }

  const result = schema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, response: noStoreJson({ error: result.error.issues[0]?.message ?? "Invalid input" }, { status: 400 }) };
}

/**
 * Wrap a private API route handler so every explicitly returned response
 * (success, authorization failure, validation failure, or conflict) is
 * marked non-cacheable. Preserve the handler's status, body, and other headers.
 */
export function withNoStore<TArgs extends unknown[], TResult extends Response>(
  handler: (...args: TArgs) => TResult | Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs) => noStoreResponse(await handler(...args));
}

// Re-export from auth for convenience
export { getSessionFromRequest, type Session } from "./auth";
