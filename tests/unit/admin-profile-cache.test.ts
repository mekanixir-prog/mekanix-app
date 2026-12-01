// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  findAdmin: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: mocks.admin,
}));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: async () => ({ adminUser: { findUnique: mocks.findAdmin } }),
}));

import { GET } from "@/app/api/admin-panel/auth/me/route";

describe("admin profile response caching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admin.mockResolvedValue({ adminId: "admin-1", role: "ADMIN" });
    mocks.findAdmin.mockResolvedValue({
      id: "admin-1",
      username: "operator",
      name: "Operator",
      email: "operator@example.test",
      role: "ADMIN",
    });
  });

  it("marks the authenticated admin profile response as private and non-cacheable", async () => {
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/auth/me"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      admin: { id: "admin-1", email: "operator@example.test" },
    });
  });

  it("also marks the unauthenticated response as non-cacheable", async () => {
    mocks.admin.mockResolvedValue(null);
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/auth/me"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
