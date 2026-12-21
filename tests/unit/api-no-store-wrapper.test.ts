import { describe, expect, it } from "vitest";
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api-helpers";

describe("withNoStore", () => {
  it("marks successful responses no-store without changing body, status, or other headers", async () => {
    const handler = withNoStore(async () =>
      NextResponse.json(
        { ok: true, id: "private-record" },
        { status: 201, headers: { "X-Request-Id": "request-1", "Cache-Control": "public, max-age=60" } },
      ),
    );

    const response = await handler(new Request("https://mekanix.test/api/private"));
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Request-Id")).toBe("request-1");
    expect(await response.json()).toEqual({ ok: true, id: "private-record" });
  });

  it("marks returned authorization and validation failures no-store while preserving their status", async () => {
    const handler = withNoStore(async (status: number) =>
      NextResponse.json({ error: "private failure" }, { status }),
    );

    for (const status of [400, 401, 403, 404, 409, 429, 503]) {
      const response = await handler(status);
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "private failure" });
    }
  });
});
