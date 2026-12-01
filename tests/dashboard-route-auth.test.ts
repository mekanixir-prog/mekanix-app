import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getDbForLib: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: mocks.getDbForLib,
}));

import { GET } from "@/app/api/dashboard/route";

describe("GET /api/dashboard authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks authentication failures as non-cacheable", async () => {
    mocks.requireAuth.mockResolvedValue(
      NextResponse.json({ error: "unauthorized" }, { status: 401 }),
    );
    const response = await GET(new Request("https://mekanix.test/api/dashboard"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.getDbForLib).not.toHaveBeenCalled();
  });

  it.each(["CUSTOMER", "TECHNICIAN", "FLEET_MANAGER", "PARTNER"])(
    "denies %s sessions before querying platform analytics",
    async (role) => {
      mocks.requireAuth.mockResolvedValue({
        userId: "user-1",
        role,
      });

      const response = await GET(
        new Request("http://localhost/api/dashboard"),
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: "دسترسی مجاز نیست",
      });
      expect(mocks.getDbForLib).not.toHaveBeenCalled();
    },
  );
});
