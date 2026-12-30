// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockWalletUpsert = vi.fn();
const mockWalletFindUnique = vi.fn();
const mockReleaseWalletTransaction = vi.fn();
const mockRequireAuth = vi.fn();
const mockGetTechnicianFromSession = vi.fn();

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    wallet: {
      upsert: (...args: any[]) => mockWalletUpsert(...args),
      findUnique: (...args: any[]) => mockWalletFindUnique(...args),
    },
  })),
}));
vi.mock("@/lib/wallet-release", () => ({
  releaseWalletTransaction: (...args: any[]) => mockReleaseWalletTransaction(...args),
}));
vi.mock("@/lib/api-helpers", () => ({
  requireAuth: (...args: any[]) => mockRequireAuth(...args),
}));
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual("@/lib/auth");
  return { ...actual, getTechnicianFromSession: (...args: any[]) => mockGetTechnicianFromSession(...args) };
});

import { GET } from "@/app/api/wallets/route";

function makeRequest() {
  return new Request("http://localhost/api/wallets", { method: "GET" });
}

function wallet(transactions: any[] = []) {
  return {
    id: "wallet-1",
    technicianId: "tech-1",
    financialUnitStatus: "VERIFIED_IRR",
    balance: 5000,
    pendingBalance: 1000,
    transactions: transactions.map((transaction) => ({ financialUnitStatus: "VERIFIED_IRR", ...transaction })),
    withdrawals: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAuth.mockResolvedValue({
    userId: "user-1", role: "TECHNICIAN", phone: "+989120000000", isGuest: false,
  });
  mockGetTechnicianFromSession.mockResolvedValue({ id: "tech-1", userId: "user-1" });
  mockWalletUpsert.mockResolvedValue(wallet());
  mockWalletFindUnique.mockResolvedValue(wallet());
  mockReleaseWalletTransaction.mockResolvedValue(true);
});

describe("GET /api/wallets — legacy PREPAY release remains paused", () => {
  it("leaves a matured historical PREPAY row unchanged on wallet read", async () => {
    const due = new Date(Date.now() - 60_000);
    const pending = wallet([
      { id: "txn-due", status: "PENDING", netAmount: 1000, holdUntil: due },
    ]);
    mockWalletUpsert.mockResolvedValueOnce(pending);
    mockWalletFindUnique.mockResolvedValueOnce(pending);

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(mockWalletUpsert).toHaveBeenCalledTimes(1);
    expect(mockWalletFindUnique).toHaveBeenCalledTimes(1);
    expect(mockReleaseWalletTransaction).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      transactions: [expect.objectContaining({ id: "txn-due", status: "PENDING" })],
    });
  });

  it("does not attempt release for future holds or non-pending transactions", async () => {
    mockWalletUpsert.mockResolvedValueOnce(wallet([
      { id: "txn-future", status: "PENDING", netAmount: 1000, holdUntil: new Date(Date.now() + 60_000) },
      { id: "txn-done", status: "AVAILABLE", netAmount: 500, holdUntil: new Date(Date.now() - 60_000) },
    ]));
    mockWalletFindUnique.mockResolvedValueOnce(wallet());

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(mockReleaseWalletTransaction).not.toHaveBeenCalled();
  });

  it("does not call a release adapter even when a historical hold is due", async () => {
    mockWalletUpsert.mockResolvedValueOnce(wallet([
      { id: "txn-due", status: "PENDING", netAmount: 1000, holdUntil: new Date(Date.now() - 60_000) },
    ]));

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(mockReleaseWalletTransaction).not.toHaveBeenCalled();
  });
});

describe("GET /api/wallets — unverified escrow protection", () => {
  it("does not release a pending transaction whose own IRR provenance is unverified", async () => {
    mockWalletUpsert.mockResolvedValueOnce(wallet([
      { id: "txn-unverified", status: "PENDING", financialUnitStatus: "UNVERIFIED", netAmount: 1000, holdUntil: new Date(Date.now() - 60_000) },
    ]));
    mockWalletFindUnique.mockResolvedValueOnce(wallet());
    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(mockReleaseWalletTransaction).not.toHaveBeenCalled();
  });

  it("does not release transactions from a wallet without verified IRR provenance", async () => {
    mockWalletUpsert.mockResolvedValueOnce({ ...wallet([
      { id: "txn-due", status: "PENDING", financialUnitStatus: "VERIFIED_IRR", netAmount: 1000, holdUntil: new Date(Date.now() - 60_000) },
    ]), financialUnitStatus: "UNVERIFIED" });
    mockWalletFindUnique.mockResolvedValueOnce(wallet());
    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(mockReleaseWalletTransaction).not.toHaveBeenCalled();
  });
});