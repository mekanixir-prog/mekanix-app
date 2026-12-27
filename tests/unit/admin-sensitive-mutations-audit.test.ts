// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdmin: vi.fn(),
  csrf: vi.fn(),
  audit: vi.fn(),
  technicianFind: vi.fn(),
  technicianUpdate: vi.fn(),
  customerFind: vi.fn(),
  customerUpdate: vi.fn(),
  userFind: vi.fn(),
  userUpdate: vi.fn(),
  categoryFind: vi.fn(),
  categoryUpdate: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: (...args: unknown[]) => mocks.getAdmin(...args),
  hasValidAdminCookieCsrf: (...args: unknown[]) => mocks.csrf(...args),
}));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    technician: {
      findUnique: (...args: unknown[]) => mocks.technicianFind(...args),
      update: (...args: unknown[]) => mocks.technicianUpdate(...args),
    },
    customer: {
      findUnique: (...args: unknown[]) => mocks.customerFind(...args),
      update: (...args: unknown[]) => mocks.customerUpdate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mocks.userFind(...args),
      update: (...args: unknown[]) => mocks.userUpdate(...args),
    },
    serviceCategory: {
      findUnique: (...args: unknown[]) => mocks.categoryFind(...args),
      update: (...args: unknown[]) => mocks.categoryUpdate(...args),
    },
  })),
}));
vi.mock("@/lib/admin-api", () => ({
  writeAuditLog: (...args: unknown[]) => mocks.audit(...args),
}));
vi.mock("@/lib/auth", () => ({
  sanitizeInput: (body: Record<string, unknown>, allowed: readonly string[]) =>
    Object.fromEntries(Object.entries(body).filter(([key]) => allowed.includes(key))),
  ALLOWED_FIELDS: { technician: ["bio"], profile: [], review: [] },
  FORBIDDEN_FIELDS: new Set(["verified", "status", "role", "userId"]),
}));
vi.mock("@/lib/user-select", () => ({ ADMIN_USER_SELECT: { id: true } }));
vi.mock("@/lib/withdrawal-admin-atomic", () => ({ updateWithdrawalAtomically: vi.fn() }));
vi.mock("@/lib/iranian-iban", () => ({ isValidIranianSheba: vi.fn(() => true) }));
vi.mock("@/lib/money/financial-read-mask", () => ({
  isSafeStoredIrrAmount: vi.fn(() => true),
  maskFinancialFields: (value: unknown) => value,
  markFinancialRecordUnverifiedWhenFieldsChanged: (value: unknown) => value,
  TECHNICIAN_FEE_FIELDS: ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"],
}));

import { PATCH } from "@/app/api/admin/[resource]/[id]/route";

const admin = { adminId: "admin-1", username: "admin", role: "SUPER_ADMIN" };
const technician = { id: "tech-1", verified: false, hourlyRate: 1000, user: { id: "user-1" } };
const customer = { id: "customer-1", userId: "user-1" };
const user = { id: "user-1", status: "ACTIVE" };
const category = { id: "category-1", basePrice: 1000 };

function request(resource: string, body: unknown) {
  return new Request(`https://mekanix.test/api/admin/${resource}/record-1`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: "https://mekanix.test" },
    body: JSON.stringify(body),
  });
}
function context(resource: string) {
  return { params: Promise.resolve({ resource, id: resource === "technicians" ? "tech-1" : resource === "customers" ? "customer-1" : "category-1" }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.csrf.mockReturnValue(true);
  mocks.getAdmin.mockResolvedValue(admin);
  mocks.audit.mockResolvedValue(undefined);
  mocks.technicianFind.mockResolvedValue(technician);
  mocks.technicianUpdate.mockResolvedValue({ ...technician, verified: true, hourlyRate: 2000 });
  mocks.customerFind.mockResolvedValue(customer);
  mocks.customerUpdate.mockResolvedValue(customer);
  mocks.userFind.mockResolvedValue(user);
  mocks.userUpdate.mockResolvedValue({ ...user, status: "SUSPENDED" });
  mocks.categoryFind.mockResolvedValue(category);
  mocks.categoryUpdate.mockResolvedValue({ ...category, basePrice: 2000 });
});

describe("admin sensitive mutation audit gate", () => {
  it("writes a strict attempt before changing technician verification", async () => {
    const response = await PATCH(request("technicians", { verified: true }), context("technicians"));
    expect(response.status).toBe(200);
    expect(mocks.audit).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "ATTEMPT_CHANGE_TECHNICIAN_VERIFICATION",
      strict: true,
      entityId: "tech-1",
    }));
    expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(mocks.technicianUpdate.mock.invocationCallOrder[0]);
    expect(mocks.technicianUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "tech-1" },
      data: { verified: true },
    }));
  });

  it("fails closed when the technician-verification attempt cannot be audited", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("audit unavailable"));
    const response = await PATCH(request("technicians", { verified: true }), context("technicians"));
    const payload = await response.json();
    expect(response.status).toBe(503);
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mocks.technicianUpdate).not.toHaveBeenCalled();
  });

  it("requires a strict audit attempt before changing technician fees", async () => {
    const response = await PATCH(request("technicians", { hourlyRate: 2000 }), context("technicians"));
    expect(response.status).toBe(200);
    expect(mocks.audit).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "ATTEMPT_UPDATE_TECHNICIAN_FEES",
      strict: true,
    }));
    expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(mocks.technicianUpdate.mock.invocationCallOrder[0]);
  });

  it("does not suspend a customer account when its pre-mutation audit fails", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("audit unavailable"));
    const response = await PATCH(request("customers", { status: "SUSPENDED" }), context("customers"));
    const payload = await response.json();
    expect(response.status).toBe(503);
    expect(payload.code).toBe("ADMIN_AUDIT_UNAVAILABLE");
    expect(mocks.userUpdate).not.toHaveBeenCalled();
    expect(mocks.customerUpdate).not.toHaveBeenCalled();
  });

  it("rejects legacy service-category basePrice edits and directs tariffs to the canonical rate card", async () => {
    const response = await PATCH(request("categories", { basePrice: 2000 }), context("categories"));
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload.code).toBe("CATEGORY_PRICE_MANAGED_BY_RATE_CARD");
    expect(mocks.categoryFind).not.toHaveBeenCalled();
    expect(mocks.categoryUpdate).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
