// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { releaseWalletTransactionWithD1 } from "@/lib/wallet-release-d1";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("D1 legacy prepayment release safety gate", () => {
  it("leaves a due historical PREPAY row and wallet aggregates unchanged", async () => {
    const sqlite = new DatabaseSync(":memory:");
    databases.push(sqlite);
    sqlite.exec(`
      CREATE TABLE "Wallet" (
        "id" TEXT PRIMARY KEY,
        "balance" INTEGER NOT NULL,
        "pendingBalance" INTEGER NOT NULL
      );
      CREATE TABLE "WalletTransaction" (
        "id" TEXT PRIMARY KEY,
        "walletId" TEXT NOT NULL,
        "kind" TEXT NOT NULL,
        "status" TEXT NOT NULL,
        "netAmount" INTEGER NOT NULL,
        "holdUntil" TEXT
      );
      CREATE TABLE "WalletLedger" (
        "id" TEXT PRIMARY KEY,
        "walletId" TEXT NOT NULL,
        "type" TEXT NOT NULL,
        "amount" INTEGER NOT NULL
      );
      INSERT INTO "Wallet" VALUES ('wallet-1', 2000, 1000);
      INSERT INTO "WalletTransaction"
        VALUES ('prepay-1', 'wallet-1', 'PREPAY', 'PENDING', 1000, '2026-10-30T09:00:00.000Z');
    `);

    const d1 = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => ({ sql, values }),
      }),
      batch: async () => {
        throw new Error("D1 batch must not run while legacy prepayment release is paused");
      },
    };

    await expect(
      releaseWalletTransactionWithD1(
        d1 as never,
        "wallet-1",
        "prepay-1",
        new Date("2026-10-30T10:00:00.000Z")
      )
    ).resolves.toBe(false);

    expect(sqlite.prepare('SELECT "balance", "pendingBalance" FROM "Wallet" WHERE "id" = ?').get("wallet-1"))
      .toEqual({ balance: 2000, pendingBalance: 1000 });
    expect(sqlite.prepare('SELECT "status" FROM "WalletTransaction" WHERE "id" = ?').get("prepay-1"))
      .toEqual({ status: "PENDING" });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "WalletLedger"').get())
      .toEqual({ count: 0 });
  });
});
