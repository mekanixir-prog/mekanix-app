// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: mocks.admin,
}));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: async () => ({ onboardingSlide: { findMany: mocks.findMany } }),
}));

import { GET } from "@/app/api/admin-panel/onboarding/route";

describe("admin onboarding GET cache policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admin.mockResolvedValue({ adminId: "admin-1", username: "operator", role: "ADMIN" });
    mocks.findMany.mockResolvedValue([{ id: "slide-1", titleFa: "عنوان" }]);
  });

  it("marks unauthenticated responses as non-cacheable", async () => {
    mocks.admin.mockResolvedValue(null);
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/onboarding"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("marks the admin slide payload as non-cacheable", async () => {
    const response = await GET(new Request("https://mekanix.test/api/admin-panel/onboarding"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toHaveLength(1);
  });
});
