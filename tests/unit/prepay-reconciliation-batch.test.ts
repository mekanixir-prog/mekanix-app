import { describe, expect, it, vi } from "vitest";
import { findLegacyPrepayEvidenceJobIds } from "@/lib/prepay-reconciliation";

describe("batch legacy prepayment evidence detection", () => {
  it("detects marker and orphan wallet/ledger rows with exact idempotency keys", async () => {
    const walletTransaction = {
      findMany: vi.fn().mockResolvedValue([
        { idempotencyKey: "prepay:job-orphan:COMMISSION" },
      ]),
    };
    const walletLedger = {
      findMany: vi.fn().mockResolvedValue([
        { idempotencyKey: "prepay:job-ledger:LEDGER_HOLD" },
      ]),
    };

    const result = await findLegacyPrepayEvidenceJobIds(
      { walletTransaction, walletLedger } as never,
      [
        { id: "job-marker", prepayPaid: true },
        { id: "job-orphan", prepayPaid: false },
        { id: "job-ledger", prepayPaid: false },
        { id: "job-clean", prepayPaid: false },
      ],
    );

    expect(result).toEqual(new Set(["job-marker", "job-orphan", "job-ledger"]));
    expect(walletTransaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: { in: expect.arrayContaining([
        "prepay:job-orphan:PREPAY",
        "prepay:job-orphan:COMMISSION",
      ]) } },
    }));
    expect(walletLedger.findMany).toHaveBeenCalledTimes(1);
  });

  it("does not query the database for an empty job collection", async () => {
    const walletTransaction = { findMany: vi.fn() };
    const walletLedger = { findMany: vi.fn() };

    const result = await findLegacyPrepayEvidenceJobIds(
      { walletTransaction, walletLedger } as never,
      [],
    );

    expect(result.size).toBe(0);
    expect(walletTransaction.findMany).not.toHaveBeenCalled();
    expect(walletLedger.findMany).not.toHaveBeenCalled();
  });
});
