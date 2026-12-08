// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  audit: vi.fn(),
  getAdmin: vi.fn(),
  csrf: vi.fn(),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    certification: {
      findFirst: (...args: any[]) => mocks.findFirst(...args),
      updateMany: (...args: any[]) => mocks.updateMany(...args),
    },
  })),
}));
vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: (...args: any[]) => mocks.getAdmin(...args),
  hasValidAdminCookieCsrf: (...args: any[]) => mocks.csrf(...args),
}));
vi.mock("@/lib/admin-api", () => ({ writeAuditLog: (...args: any[]) => mocks.audit(...args) }));

import { PATCH } from "@/app/api/admin/technicians/[id]/certifications/[certId]/route";

const before = {
  id: "cert-1",
  technicianId: "tech-1",
  name: "Hydraulic Systems",
  issuer: "Training Center",
  year: 2024,
  verified: false,
};
const updated = { ...before, verified: true };

function request(body: unknown = { verified: true }) {
  return new Request("http://localhost/api/admin/technicians/tech-1/certifications/cert-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const context = { params: Promise.resolve({ id: "tech-1", certId: "cert-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.csrf.mockReturnValue(true);
  mocks.getAdmin.mockResolvedValue({ adminId: "admin-1", username: "admin", role: "SUPER_ADMIN" });
  mocks.audit.mockResolvedValue(undefined);
  mocks.findFirst.mockResolvedValueOnce(before).mockResolvedValueOnce(updated);
  mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe("admin technician certification verification", () => {
  it("writes a strict attempt, performs a technician-scoped compare-and-set, then records the outcome", async () => {
    const response = await PATCH(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.audit).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "ATTEMPT_CHANGE_TECHNICIAN_CERTIFICATION_VERIFICATION",
      strict: true,
      entityId: "cert-1",
    }));
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "cert-1", technicianId: "tech-1", verified: false },
      data: { verified: true },
    });
    expect(mocks.audit).toHaveBeenNthCalledWith(2, expect.objectContaining({
      action: "CHANGE_TECHNICIAN_CERTIFICATION_VERIFICATION",
    }));
  });

  it("does not mutate when the pre-mutation audit record cannot be stored", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("audit unavailable"));
    const response = await PATCH(request(), context);
    const payload = await response.json();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("does not allow a certificate ID belonging to another technician", async () => {
    mocks.findFirst.mockReset();
    mocks.findFirst.mockResolvedValue(null);
    const response = await PATCH(request(), context);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects malformed verification values", async () => {
    const response = await PATCH(request({ verified: "true" }), context);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns an idempotent result when the requested value is already set", async () => {
    mocks.findFirst.mockReset();
    mocks.findFirst.mockResolvedValue(before);
    const response = await PATCH(request({ verified: false }), context);
    expect(response.status).toBe(200);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("rejects requests without the admin CSRF signal", async () => {
    mocks.csrf.mockReturnValue(false);
    const response = await PATCH(request(), context);
    expect(response.status).toBe(403);
    expect(mocks.getAdmin).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });
});
