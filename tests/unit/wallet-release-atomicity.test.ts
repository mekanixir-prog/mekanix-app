// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  releaseWalletTransaction,
  releaseWalletTransactionWithD1,
  releaseWalletTransactionWithPrisma,
} from "@/lib/wallet-release";

describe("legacy prepayment wallet release safety gate", () => {
  it("does not open a Prisma transaction or mutate wallet records", async () => {
    const db = { $transaction: vi.fn() } as any;

    await expect(
      releaseWalletTransactionWithPrisma(db, "wallet-1", "prepay-1", new Date())
    ).resolves.toBe(false);

    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("does not prepare or batch D1 statements for a legacy prepayment", async () => {
    const d1 = {
      prepare: vi.fn(),
      batch: vi.fn(),
    };

    await expect(
      releaseWalletTransactionWithD1(d1, "wallet-1", "prepay-1", new Date())
    ).resolves.toBe(false);

    expect(d1.prepare).not.toHaveBeenCalled();
    expect(d1.batch).not.toHaveBeenCalled();
  });

  it("keeps the app-level release entry point fail-closed", async () => {
    const db = { $transaction: vi.fn() } as any;

    await expect(
      releaseWalletTransaction(db, "wallet-1", "prepay-1", new Date())
    ).resolves.toBe(false);

    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
