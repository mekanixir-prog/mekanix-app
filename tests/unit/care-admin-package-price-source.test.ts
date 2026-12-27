import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/care/admin/packages/route";

const { mockRequireAuth, mockRequireRole, mockReadBody, mockCreatePackage } = vi.hoisted(() => ({
  mockRequireAuth: vi.fn(),
  mockRequireRole: vi.fn(),
  mockReadBody: vi.fn(),
  mockCreatePackage: vi.fn(),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({})),
}));
vi.mock("@/lib/api-helpers", () => ({
  noStoreJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
  noStoreResponse: (response: Response) => response,
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));
vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));
vi.mock("@/lib/care-record-validation", () => ({
  CareRecordValidationError: class CareRecordValidationError extends Error {},
  readCareJsonRequest: (...args: unknown[]) => mockReadBody(...args),
}));
vi.mock("@/lib/admin-audit-atomic", () => ({
  createCarePackageWithAudit: (...args: unknown[]) => mockCreatePackage(...args),
}));

describe("CARE package price-source containment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ userId: "admin-1", role: "ADMIN" });
    mockRequireRole.mockReturnValue(null);
    mockReadBody.mockResolvedValue({
      name: "Periodic service",
      nameFa: "سرویس دوره‌ای",
      category: "periodic",
      basePrice: 999_999_999,
      order: 1,
    });
    mockCreatePackage.mockResolvedValue({ id: "pkg-1", basePrice: 0 });
  });

  it("does not persist client-supplied ServicePackage.basePrice as a tariff", async () => {
    const response = await POST(new Request("https://mekanix.test/api/care/admin/packages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }));

    expect(response.status).toBe(200);
    const input = mockCreatePackage.mock.calls[0][1];
    expect(input.basePrice).toBe(0);
    expect(input.basePrice).not.toBe(999_999_999);
  });
});
