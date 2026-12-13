// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  releaseWalletTransaction,
  releaseWalletTransactionWithPrisma,
} from "@/lib/wallet-release";

describe("wallet escrow release pause contract", () => {
  function makeForbiddenDb() {
    return new Proxy({}, {
      get() {
        throw new Error("paused wallet release must not access the database");
      },
    });
  }

  it("does not query or mutate PostgreSQL while legacy PREPAY settlement is unresolved", async () => {
    const db = makeForbiddenDb();
    await expect(releaseWalletTransactionWithPrisma(
      db as never,
      "wallet-fixture",
      "transaction-fixture",
      new Date("2026-11-01T06:00:00.000Z"),
    )).resolves.toBe(false);
  });

  it("keeps the app fallback paused without reading the Prisma client", async () => {
    const db = makeForbiddenDb();
    await expect(releaseWalletTransaction(
      db as never,
      "wallet-fixture",
      "transaction-fixture",
      new Date("2026-11-01T06:00:00.000Z"),
    )).resolves.toBe(false);
  });

  it("does not invoke any persistence callback", async () => {
    const read = vi.fn(() => {
      throw new Error("unexpected database read");
    });
    const write = vi.fn(() => {
      throw new Error("unexpected database write");
    });
    const db = new Proxy({}, {
      get() {
        read();
        return { update: write, updateMany: write, create: write, createMany: write };
      },
    });

    await expect(releaseWalletTransactionWithPrisma(
      db as never,
      "wallet-fixture",
      "transaction-fixture",
      new Date("2026-11-01T06:00:00.000Z"),
    )).resolves.toBe(false);

    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
