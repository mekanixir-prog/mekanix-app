// @vitest-environment node
// MEKANIX — SEC-4 Admin Audit Log Tests (Bundle 3)
// ============================================================================
// Verifies admin PATCH audit logging and fail-closed gates for sensitive writes.
// ============================================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTechnicianFindUnique = vi.fn();
const mockTechnicianUpdate = vi.fn();
const mockCustomerFindUnique = vi.fn();
const mockCustomerUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockServiceCategoryFindUnique = vi.fn();
const mockServiceCategoryUpdate = vi.fn();
const mockReviewFindUnique = vi.fn();
const mockReviewUpdate = vi.fn();
const mockPaymentFindUnique = vi.fn();
const mockPaymentUpdate = vi.fn();
const mockAuditLogCreate = vi.fn();

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    technician: {
      findUnique: (...args: any[]) => mockTechnicianFindUnique(...args),
      update: (...args: any[]) => mockTechnicianUpdate(...args),
    },
    customer: {
      findUnique: (...args: any[]) => mockCustomerFindUnique(...args),
      update: (...args: any[]) => mockCustomerUpdate(...args),
    },
    user: {
      findUnique: (...args: any[]) => mockUserFindUnique(...args),
      update: (...args: any[]) => mockUserUpdate(...args),
    },
    serviceCategory: {
      findUnique: (...args: any[]) => mockServiceCategoryFindUnique(...args),
      update: (...args: any[]) => mockServiceCategoryUpdate(...args),
    },
    review: {
      findUnique: (...args: any[]) => mockReviewFindUnique(...args),
      update: (...args: any[]) => mockReviewUpdate(...args),
    },
    payment: {
      findUnique: (...args: any[]) => mockPaymentFindUnique(...args),
      update: (...args: any[]) => mockPaymentUpdate(...args),
    },
    auditLog: { create: (...args: any[]) => mockAuditLogCreate(...args) },
  })),
}));

vi.mock("@/lib/admin-auth", () => ({
  hasValidAdminCookieCsrf: vi.fn().mockReturnValue(true),
  getAdminFromRequest: vi.fn().mockResolvedValue({
    adminId: "admin-1",
    username: "admin",
    role: "SUPER_ADMIN",
  }),
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual("@/lib/auth");
  return {
    ...actual,
    requireRole: vi.fn().mockReturnValue(null),
  };
});

const mockWriteAuditLog = vi.fn();
vi.mock("@/lib/admin-api", () => ({
  writeAuditLog: (...args: any[]) => mockWriteAuditLog(...args),
  getPagination: vi.fn(),
  getQuery: vi.fn(),
  daysAgo: vi.fn(),
}));

import { PATCH } from "@/app/api/admin/[resource]/[id]/route";

function makePatchRequest(resource: string, id: string, body: Record<string, any>): Request {
  return new Request(`http://localhost/api/admin/${resource}/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockWriteAuditLog.mockResolvedValue(undefined);
  mockAuditLogCreate.mockResolvedValue({});
});

describe("SEC-4 — admin PATCH audit logging", () => {
  it("writes a strict attempt before UPDATE_TECHNICIAN when technician fees change", async () => {
    const before = { id: "tech-1", bio: "old bio", hourlyRate: 50 };
    const after = { id: "tech-1", bio: "new bio", hourlyRate: 75, user: { id: "user-1" } };
    mockTechnicianFindUnique.mockResolvedValue(before);
    mockTechnicianUpdate.mockResolvedValue(after);

    const req = makePatchRequest("technicians", "tech-1", { bio: "new bio", hourlyRate: 75 });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "technicians", id: "tech-1" }) });

    expect(res.status).toBe(200);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(2);
    expect(mockWriteAuditLog).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "ATTEMPT_UPDATE_TECHNICIAN_FEES",
      strict: true,
      entity: "technician",
      entityId: "tech-1",
    }));
    expect(mockWriteAuditLog).toHaveBeenNthCalledWith(2, expect.objectContaining({
      action: "UPDATE_TECHNICIAN",
      entity: "technician",
      entityId: "tech-1",
      before,
      after,
    }));
    expect(mockWriteAuditLog.mock.invocationCallOrder[0]).toBeLessThan(mockTechnicianUpdate.mock.invocationCallOrder[0]);
  });

  it("writes a strict attempt before CHANGE_USER_STATUS and then audits the outcome and customer update", async () => {
    const beforeCustomer = { id: "cust-1", userId: "user-1", company: "Old Co" };
    const afterCustomer = { id: "cust-1", userId: "user-1", company: "New Co", user: { id: "user-1", status: "SUSPENDED" } };
    const beforeUser = { id: "user-1", status: "ACTIVE" };

    mockCustomerFindUnique
      .mockResolvedValueOnce({ userId: "user-1" })
      .mockResolvedValueOnce(beforeCustomer);
    mockUserFindUnique.mockResolvedValue(beforeUser);
    mockUserUpdate.mockResolvedValue({});
    mockCustomerUpdate.mockResolvedValue(afterCustomer);

    const req = makePatchRequest("customers", "cust-1", { status: "SUSPENDED", company: "New Co" });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "customers", id: "cust-1" }) });

    expect(res.status).toBe(200);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(3);
    expect(mockWriteAuditLog).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "ATTEMPT_CHANGE_USER_STATUS",
      strict: true,
      entity: "user",
      entityId: "user-1",
    }));
    expect(mockWriteAuditLog).toHaveBeenNthCalledWith(2, expect.objectContaining({
      action: "CHANGE_USER_STATUS",
      entity: "user",
      entityId: "user-1",
    }));
    expect(mockWriteAuditLog).toHaveBeenNthCalledWith(3, expect.objectContaining({
      action: "UPDATE_CUSTOMER",
      entity: "customer",
      entityId: "cust-1",
    }));
    expect(mockWriteAuditLog.mock.invocationCallOrder[0]).toBeLessThan(mockUserUpdate.mock.invocationCallOrder[0]);
  });

  it("keeps ordinary profile edits best-effort when no sensitive field changes", async () => {
    mockWriteAuditLog.mockRejectedValue(new Error("audit log service down"));
    const before = { id: "tech-1", bio: "old" };
    const after = { id: "tech-1", bio: "new", user: { id: "user-1" } };
    mockTechnicianFindUnique.mockResolvedValue(before);
    mockTechnicianUpdate.mockResolvedValue(after);

    const req = makePatchRequest("technicians", "tech-1", { bio: "new" });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "technicians", id: "tech-1" }) });

    expect(res.status).toBe(200);
    expect(mockTechnicianUpdate).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
  });

  it("fails closed and does not change technician fees if the attempt audit fails", async () => {
    mockWriteAuditLog.mockRejectedValueOnce(new Error("audit unavailable"));
    mockTechnicianFindUnique.mockResolvedValue({ id: "tech-1", hourlyRate: 1000 });

    const req = makePatchRequest("technicians", "tech-1", { hourlyRate: 2000 });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "technicians", id: "tech-1" }) });
    const payload = await res.json();

    expect(res.status).toBe(503);
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mockTechnicianUpdate).not.toHaveBeenCalled();
  });

  it("fails closed and does not change customer user status if the attempt audit fails", async () => {
    mockWriteAuditLog.mockRejectedValueOnce(new Error("audit unavailable"));
    mockCustomerFindUnique.mockResolvedValueOnce({ userId: "user-1" });
    mockUserFindUnique.mockResolvedValue({ id: "user-1", status: "ACTIVE" });

    const req = makePatchRequest("customers", "cust-1", { status: "SUSPENDED" });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "customers", id: "cust-1" }) });
    const payload = await res.json();

    expect(res.status).toBe(503);
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockCustomerUpdate).not.toHaveBeenCalled();
  });

  it("fails closed and does not change category base price if the attempt audit fails", async () => {
    mockWriteAuditLog.mockRejectedValueOnce(new Error("audit unavailable"));
    mockServiceCategoryFindUnique.mockResolvedValue({ id: "cat-1", basePrice: 1000 });

    const req = makePatchRequest("categories", "cat-1", { basePrice: 2000 });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "categories", id: "cat-1" }) });
    const payload = await res.json();

    expect(res.status).toBe(503);
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mockServiceCategoryUpdate).not.toHaveBeenCalled();
  });

  it("audits ordinary category changes without requiring the sensitive price gate", async () => {
    const before = { id: "cat-1", name: "Old" };
    const after = { id: "cat-1", name: "New" };
    mockServiceCategoryFindUnique.mockResolvedValue(before);
    mockServiceCategoryUpdate.mockResolvedValue(after);

    const req = makePatchRequest("categories", "cat-1", { name: "New" });
    const res = await PATCH(req, { params: Promise.resolve({ resource: "categories", id: "cat-1" }) });

    expect(res.status).toBe(200);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "UPDATE_CATEGORY",
      entity: "serviceCategory",
      entityId: "cat-1",
    }));
  });
});
