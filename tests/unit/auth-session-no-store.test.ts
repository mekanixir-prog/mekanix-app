// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSessionFromRequest: vi.fn(),
  getDbForLib: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getSessionFromRequest: mocks.getSessionFromRequest,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: mocks.getDbForLib,
}));

vi.mock("@/lib/money/financial-read-mask", () => ({
  maskTechnicianFinancialData: (value: unknown) => value,
}));

import { GET, POST } from "@/app/api/auth/session/route";

const user = {
  id: "user-1",
  email: "customer@example.test",
  phone: "+989121234567",
  phoneVerified: true,
  name: "Customer",
  avatar: null,
  role: "CUSTOMER",
  status: "ACTIVE",
  country: "IR",
  currency: "IRR",
  language: "fa",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  customer: { id: "customer-1" },
  technician: null,
};

const request = (method: "GET" | "POST") =>
  new Request("https://mekanix.test/api/auth/session", { method });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSessionFromRequest.mockResolvedValue({ userId: "user-1" });
  mocks.getDbForLib.mockResolvedValue({
    user: { findUnique: vi.fn().mockResolvedValue(user) },
    customer: { create: vi.fn() },
  });
});

describe("authenticated session responses are not cacheable", () => {
  it("marks unauthenticated GET responses no-store", async () => {
    mocks.getSessionFromRequest.mockResolvedValueOnce(null);
    const response = await GET(request("GET"));
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("marks unauthenticated POST responses no-store", async () => {
    mocks.getSessionFromRequest.mockResolvedValueOnce(null);
    const response = await POST(request("POST"));
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("marks successful GET responses no-store", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ user: { id: "user-1" } });
  });

  it("marks successful POST responses no-store", async () => {
    const response = await POST(request("POST"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ user: { id: "user-1" } });
  });
});
