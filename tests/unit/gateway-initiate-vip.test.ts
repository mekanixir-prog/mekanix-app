// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/gateway/initiate/route";

const TEST_IDEMPOTENCY_KEY = "t".repeat(24);

const mockRequireAuth = vi.fn();
const mockVipPlanFindUnique = vi.fn();
const mockGatewayCreate = vi.fn();
const mockGatewayFindUnique = vi.fn();

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    vipPlan: { findUnique: (...args: unknown[]) => mockVipPlanFindUnique(...args) },
    paymentGatewayLog: {
      create: (...args: unknown[]) => mockGatewayCreate(...args),
      findUnique: (...args: unknown[]) => mockGatewayFindUnique(...args),
    },
  })),
}));

function request(body: unknown): Request {
  return new Request("http://localhost/api/gateway/initiate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("VIP gateway initiation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mockVipPlanFindUnique.mockResolvedValue({
      id: "plan-gold",
      name: "Gold",
      priceIrr: 125_000,
      durationDays: 30,
      financialUnitStatus: "VERIFIED_IRR",
      active: true,
    });
    mockGatewayFindUnique.mockResolvedValue(null);
    mockGatewayCreate.mockImplementation(async ({ data }: { data: { code: string; referenceId: string; amount: number; targetPlanDurationDays: number } }) => ({
      code: data.code,
      referenceId: data.referenceId,
      amount: data.amount,
      targetPlanDurationDays: data.targetPlanDurationDays,
    }));
  });

  it("uses the server-owned plan price and ignores a client-supplied amount", async () => {
    const response = await POST(request({
      purpose: "vip",
      planId: "plan-gold",
      idempotencyKey: TEST_IDEMPOTENCY_KEY,
      amount: 1,
      mobile: "09120000000",
      cardNumber: "6037991234567890",
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.amount).toBe(125_000);
    expect(body.currency).toBe("IRR");
    expect(body.planId).toBe("plan-gold");

    const createArgs = mockGatewayCreate.mock.calls[0][0];
    expect(createArgs.data.amount).toBe(125_000);
    expect(createArgs.data.targetPlanId).toBe("plan-gold");
    expect(createArgs.data.targetPlanDurationDays).toBe(30);
    expect(body.durationDays).toBe(30);
    expect(createArgs.data.idempotencyKey).toBe(TEST_IDEMPOTENCY_KEY);
    expect(createArgs.data.purpose).toBe("vip");
    expect(createArgs.data.financialUnitStatus).toBe("VERIFIED_IRR");
    expect(createArgs.data.cardNumber).toBeNull();
    expect(createArgs.data.mobile).toBeNull();
  });

  it("replays the existing attempt when the same user retries with the same key", async () => {
    mockGatewayFindUnique.mockResolvedValue({
      code: "PG-existing", referenceId: "SIM-existing", amount: 125_000,
      userId: "customer-1", purpose: "vip", targetPlanId: "plan-gold",
      targetPlanDurationDays: 30,
      currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "REDIRECTED",
    });
    const response = await POST(request({ purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.code).toBe("PG-existing");
    expect(body.reused).toBe(true);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("reuses the original attempt snapshot when the plan price changes", async () => {
    mockVipPlanFindUnique.mockResolvedValue({
      id: "plan-gold", name: "Gold", priceIrr: 150_000,
      durationDays: 30,
      financialUnitStatus: "VERIFIED_IRR", active: true,
    });
    mockGatewayFindUnique.mockResolvedValue({
      code: "PG-original", referenceId: "SIM-original", amount: 125_000,
      userId: "customer-1", purpose: "vip", targetPlanId: "plan-gold",
      targetPlanDurationDays: 30,
      currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "REDIRECTED",
    });
    const response = await POST(request({ purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.amount).toBe(125_000);
    expect(body.reused).toBe(true);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("replays the immutable attempt even after its plan is deactivated", async () => {
    mockVipPlanFindUnique.mockResolvedValue({
      id: "plan-gold", name: "Gold", priceIrr: 150_000,
      durationDays: 365, financialUnitStatus: "VERIFIED_IRR", active: false,
    });
    mockGatewayFindUnique.mockResolvedValue({
      code: "PG-original", referenceId: "SIM-original", amount: 125_000,
      userId: "customer-1", purpose: "vip", targetPlanId: "plan-gold",
      targetPlanDurationDays: 30,
      currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "REDIRECTED",
    });

    const response = await POST(request({
      purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY,
    }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.amount).toBe(125_000);
    expect(body.durationDays).toBe(30);
    expect(body.reused).toBe(true);
    expect(mockVipPlanFindUnique).not.toHaveBeenCalled();
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("rejects reuse of a key for a different user or plan", async () => {
    mockGatewayFindUnique.mockResolvedValue({
      code: "PG-existing", referenceId: "SIM-existing", amount: 125_000,
      userId: "someone-else", purpose: "vip", targetPlanId: "plan-gold",
      targetPlanDurationDays: 30,
      currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "REDIRECTED",
    });
    const response = await POST(request({ purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY }));
    expect(response.status).toBe(409);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("recovers the winning attempt when concurrent requests race on the unique key", async () => {
    const winner = {
      code: "PG-race-winner", referenceId: "SIM-race-winner", amount: 125_000,
      userId: "customer-1", purpose: "vip", targetPlanId: "plan-gold",
      targetPlanDurationDays: 30,
      currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "REDIRECTED",
    };
    mockGatewayFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    mockGatewayCreate.mockRejectedValueOnce({ code: "P2002", message: "Unique constraint failed" });

    const response = await POST(request({
      purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.code).toBe("PG-race-winner");
    expect(body.reused).toBe(true);
    expect(mockGatewayCreate).toHaveBeenCalledTimes(1);
  });

  it("requires an idempotency key", async () => {
    const response = await POST(request({ purpose: "vip", planId: "plan-gold" }));
    expect(response.status).toBe(400);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("rejects a plan whose financial unit provenance is not verified", async () => {
    mockVipPlanFindUnique.mockResolvedValue({
      id: "plan-gold",
      name: "Gold",
      priceIrr: 125_000,
      durationDays: 30,
      financialUnitStatus: "UNVERIFIED",
      active: true,
    });

    const response = await POST(request({ purpose: "vip", planId: "plan-gold", idempotencyKey: TEST_IDEMPOTENCY_KEY }));
    expect(response.status).toBe(409);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("rejects an inactive or missing plan", async () => {
    mockVipPlanFindUnique.mockResolvedValue(null);
    const response = await POST(request({ purpose: "vip", planId: "missing", idempotencyKey: TEST_IDEMPOTENCY_KEY }));
    expect(response.status).toBe(404);
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });

  it("does not accept a generic purpose or an unbound request", async () => {
    const wrongPurpose = await POST(request({ purpose: "wallet_topup", planId: "plan-gold" }));
    const missingPlan = await POST(request({ purpose: "vip", amount: 125_000 }));

    expect(wrongPurpose.status).toBe(400);
    expect(missingPlan.status).toBe(400);
    expect(mockVipPlanFindUnique).not.toHaveBeenCalled();
    expect(mockGatewayCreate).not.toHaveBeenCalled();
  });
});
