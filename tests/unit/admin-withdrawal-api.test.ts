// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  list: vi.fn(),
  find: vi.fn(),
  notify: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
  events: [] as string[],
  paymentFind: vi.fn(),
  paymentUpdate: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({
  getAdminFromRequest: mocks.admin,
  hasValidAdminCookieCsrf: (req: Request) => {
    const cookie = req.headers.get("cookie") || "";
    if (!cookie.split(";").some((part) => part.trim().startsWith("mekanix_admin_session="))) return true;
    let origin: string;
    try { origin = new URL(req.url).origin; } catch { return false; }
    const suppliedOrigin = req.headers.get("origin");
    if (suppliedOrigin) {
      try { if (new URL(suppliedOrigin).origin !== origin) return false; } catch { return false; }
    } else if (req.headers.get("sec-fetch-site") !== "same-origin") return false;
    const fetchSite = req.headers.get("sec-fetch-site");
    return !fetchSite || fetchSite === "same-origin";
  },
}));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: async () => ({
    withdrawalRequest: {
      findMany: mocks.list,
      findUnique: mocks.find,
    },
    notification: { create: mocks.notify },
    payment: { findUnique: mocks.paymentFind, update: mocks.paymentUpdate },
  }),
}));
vi.mock("@/lib/withdrawal-admin-atomic", () => ({
  updateWithdrawalAtomically: mocks.update,
}));
vi.mock("@/lib/admin-api", () => ({ writeAuditLog: mocks.audit }));

import { GET } from "@/app/api/admin/[resource]/route";
import { PATCH } from "@/app/api/admin/[resource]/[id]/route";

const admin = { adminId: "admin-1", username: "operator", role: "ADMIN" };
const before = {
  id: "wd-1", walletId: "wallet-1", amount: 500, financialUnitStatus: "VERIFIED_IRR", method: "bank", shebaNumber: "IR123456789012345678901234", status: "REQUESTED",
  wallet: { financialUnitStatus: "VERIFIED_IRR", technician: { userId: "tech-user-1", user: { name: "Technician" } } },
};
const after = { ...before, status: "APPROVED" };

function request(body?: unknown, extraHeaders: Record<string, string> = {}) {
  return new Request("https://mekanix.test/api/admin/withdrawals/wd-1", {
    method: body === undefined ? "GET" : "PATCH",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admin.mockResolvedValue(admin);
  mocks.list.mockResolvedValue([before]);
  mocks.find.mockResolvedValueOnce(before).mockResolvedValue(after);
  mocks.update.mockResolvedValue(true);
  mocks.notify.mockResolvedValue({});
  mocks.events.length = 0;
  mocks.audit.mockImplementation(async () => { mocks.events.push("audit"); });
  mocks.update.mockImplementation(async () => { mocks.events.push("update"); return true; });
});

describe("admin withdrawal API", () => {
  it("rejects cross-origin cookie-authenticated admin mutations before DB access", async () => {
    const response = await PATCH(request(
      { status: "APPROVED" },
      {
        cookie: "mekanix_admin_session=valid-admin-cookie",
        origin: "https://attacker.example",
        "sec-fetch-site": "cross-site",
      },
    ), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(403);
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("allows same-origin cookie-authenticated admin mutations", async () => {
    const response = await PATCH(request(
      { status: "APPROVED" },
      {
        cookie: "mekanix_admin_session=valid-admin-cookie",
        origin: "https://mekanix.test",
        "sec-fetch-site": "same-origin",
      },
    ), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });


  it("lists withdrawal requests with technician identity", async () => {
    const response = await GET(request(), { params: Promise.resolve({ resource: "withdrawals" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("durably audits before approval and records the committed transition", async () => {
    const response = await PATCH(request({ status: "APPROVED" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      withdrawalId: "wd-1", action: "APPROVED", adminId: "admin-1",
    }));
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({
      action: "ATTEMPT_WITHDRAWAL_APPROVED",
      strict: true,
    });
    expect(mocks.events.indexOf("audit")).toBeLessThan(mocks.events.indexOf("update"));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown transitions before any financial write", async () => {
    const response = await PATCH(request({ status: "CANCELLED" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects malformed Iranian IBANs before marking a payout paid", async () => {
    mocks.find.mockReset();
    mocks.find.mockResolvedValueOnce({ ...before, status: "APPROVED", shebaNumber: "IR002960000000100324200001" });
    const response = await PATCH(request({ status: "PAID", transactionReference: "BANK-TRX-2026-0001" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("records PAID only when the bank destination has a valid Sheba checksum", async () => {
    const validSheba = "IR062960000000100324200001";
    const validBefore = { ...before, status: "APPROVED", shebaNumber: validSheba };
    mocks.find.mockReset();
    mocks.find
      .mockResolvedValueOnce(validBefore)
      .mockResolvedValueOnce({ ...validBefore, status: "PAID", txnId: "BANK-TRX-2026-0001" });

    const response = await PATCH(request({ status: "PAID", transactionReference: "BANK-TRX-2026-0001" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      withdrawalId: "wd-1", action: "PAID", adminId: "admin-1", payoutReference: "BANK-TRX-2026-0001",
    }));
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({
      action: "ATTEMPT_WITHDRAWAL_PAID",
      strict: true,
    });
    expect(mocks.events.indexOf("audit")).toBeLessThan(mocks.events.indexOf("update"));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });

  it("requires a real external bank reference before marking an approved withdrawal paid", async () => {
    const approved = { ...before, status: "APPROVED", shebaNumber: "IR062960000000100324200001" };
    mocks.find.mockReset().mockResolvedValueOnce(approved);
    const response = await PATCH(request({ status: "PAID" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("does not mark a masked card destination as paid", async () => {
    mocks.find.mockReset();
    mocks.find.mockResolvedValueOnce({ ...before, status: "APPROVED", method: "card", shebaNumber: null });
    const response = await PATCH(request({ status: "PAID", transactionReference: "BANK-TRX-2026-0001" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("refuses to mark a card-only withdrawal as paid because the full card number is not stored", async () => {
    mocks.find.mockReset()
      .mockResolvedValueOnce({ ...before, status: "APPROVED", method: "card", shebaNumber: null });
    const response = await PATCH(request({ status: "PAID", transactionReference: "BANK-TRX-2026-0001" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("keeps a committed approval successful when the notification service is unavailable", async () => {
    mocks.notify.mockRejectedValueOnce(new Error("notification provider unavailable"));
    const response = await PATCH(request({ status: "APPROVED" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
  });

  it("does not mutate a withdrawal when durable audit persistence fails", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("audit database unavailable"));
    const response = await PATCH(request({ status: "APPROVED" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "WITHDRAWAL_AUDIT_UNAVAILABLE" });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("returns conflict when another administrator already changed the state", async () => {
    mocks.update.mockResolvedValue(false);
    mocks.find.mockReset().mockResolvedValueOnce({
      ...before, status: "APPROVED", shebaNumber: "IR062960000000100324200001",
    });
    const response = await PATCH(request({ status: "PAID", transactionReference: "BANK-TRX-2026-0001" }), {
      params: Promise.resolve({ resource: "withdrawals", id: "wd-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it.each(["PENDING", "SUCCEEDED", "FAILED", "REFUNDED"])(
    "does not allow generic admin PATCH to force a verified payment into %s",
    async (status) => {
      mocks.paymentFind.mockResolvedValue({
        id: "pay-1",
        amount: 500,
        currency: "IRR",
        financialUnitStatus: "VERIFIED_IRR",
        status: "PENDING",
      });
      const response = await PATCH(request({ status }), {
        params: Promise.resolve({ resource: "payments", id: "pay-1" }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "PAYMENT_STATUS_REQUIRES_RECONCILIATION",
      });
      expect(mocks.paymentUpdate).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    },
  );

});
