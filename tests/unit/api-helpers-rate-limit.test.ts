// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  rateLimitAsync: vi.fn(),
  getClientId: vi.fn(),
  getSessionFromRequest: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimitAsync: mocks.rateLimitAsync,
  getClientId: mocks.getClientId,
  rateLimit: vi.fn(() => ({ success: true, resetMs: 60_000 })),
}));
vi.mock("@/lib/auth", () => ({
  getSessionFromRequest: mocks.getSessionFromRequest,
}));

import { noStoreResponse, requireAuth, validateBody } from "@/lib/api-helpers";

const req = new Request("https://mekanix.test/api/private", {
  headers: { "x-forwarded-for": "203.0.113.20" },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getClientId.mockReturnValue("203.0.113.20");
  mocks.rateLimitAsync.mockResolvedValue({ success: true, resetMs: 60_000 });
  mocks.getSessionFromRequest.mockResolvedValue({ userId: "u1", role: "CUSTOMER" });
});

describe("requireAuth shared rate-limit failure behavior", () => {
  it("returns 503 before session lookup when the shared counter is unavailable", async () => {
    mocks.rateLimitAsync.mockResolvedValue({
      success: false, resetMs: 30_000, unavailable: true,
    });
    const response = await requireAuth(req);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(503);
    expect((response as Response).headers.get("Retry-After")).toBe("30");
    expect((response as Response).headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.getSessionFromRequest).not.toHaveBeenCalled();
  });

  it("returns 429 when the shared counter denies an over-limit request", async () => {
    mocks.rateLimitAsync.mockResolvedValue({ success: false, resetMs: 45_000 });
    const response = await requireAuth(req);
    expect((response as Response).status).toBe(429);
    expect((response as Response).headers.get("Retry-After")).toBe("45");
    expect((response as Response).headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.getSessionFromRequest).not.toHaveBeenCalled();
  });

  it("returns an uncached 401 when the request has no session", async () => {
    mocks.getSessionFromRequest.mockResolvedValue(null);
    const response = await requireAuth(req);
    expect((response as Response).status).toBe(401);
    expect((response as Response).headers.get("Cache-Control")).toBe("no-store");
  });

  it("checks the session only after the shared rate-limit budget allows the request", async () => {
    const response = await requireAuth(req);
    expect(response).toEqual({ userId: "u1", role: "CUSTOMER" });
    expect(mocks.getSessionFromRequest).toHaveBeenCalledTimes(1);
  });
});

describe("validateBody bounded streaming parser", () => {
  it("cancels oversized chunked bodies without relying on Content-Length", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(20)));
        controller.enqueue(new TextEncoder().encode("y".repeat(20)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = { headers: new Headers(), body: stream } as unknown as Request;

    const result = await validateBody(request, z.object({ status: z.string() }), 32);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(413);
      expect(result.response.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(cancelled).toBe(true);
  });

  it("returns no-store for malformed JSON", async () => {
    const request = new Request("https://mekanix.test/api/private", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid",
    });
    const result = await validateBody(request, z.object({ status: z.string() }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      expect(result.response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("parses bounded JSON delivered across multiple chunks", async () => {
    const encoder = new TextEncoder();
    const chunks = [encoder.encode('{"status":'), encoder.encode('"ok"}')];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const request = { headers: new Headers(), body: stream } as unknown as Request;

    await expect(validateBody(request, z.object({ status: z.string() }), 32))
      .resolves.toEqual({ ok: true, data: { status: "ok" } });
  });
});


describe("noStoreResponse", () => {
  it("adds no-store without discarding existing response headers", () => {
    const response = new Response("denied", { status: 403, headers: { "X-Policy": "admin-only" } });
    const result = noStoreResponse(response);
    expect(result).toBe(response);
    expect(result.status).toBe(403);
    expect(result.headers.get("X-Policy")).toBe("admin-only");
    expect(result.headers.get("Cache-Control")).toBe("no-store");
  });
});
