// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireRole: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/auth", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: async () => ({ mechanicApplication: { findMany: mocks.findMany } }),
}));

import { GET } from "@/app/api/mechanic-applications/route";

describe("admin mechanic application list cache policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ userId: "admin-1", role: "ADMIN" });
    mocks.requireRole.mockReturnValue(null);
    mocks.findMany.mockResolvedValue([]);
  });

  it("marks unauthenticated responses as non-cacheable", async () => {
    mocks.requireAuth.mockResolvedValue(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
    const response = await GET(new Request("https://mekanix.test/api/mechanic-applications"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("marks forbidden responses as non-cacheable", async () => {
    mocks.requireRole.mockReturnValue(NextResponse.json({ error: "forbidden" }, { status: 403 }));
    const response = await GET(new Request("https://mekanix.test/api/mechanic-applications"));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("marks the PII-bearing admin application list as non-cacheable", async () => {
    const response = await GET(new Request("https://mekanix.test/api/mechanic-applications"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual([]);
  });
});
