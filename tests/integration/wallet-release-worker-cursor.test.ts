// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

const { release } = vi.hoisted(() => ({ release: vi.fn() }));
vi.mock("../../src/lib/wallet-release-d1", () => ({
  releaseWalletTransactionWithD1: release,
}));

import worker from "../../workers/wallet-release/index";

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE "WalletTransaction" (
      "id" TEXT PRIMARY KEY,
      "walletId" TEXT NOT NULL,
      "kind" TEXT NOT NULL DEFAULT 'PREPAY',
      "status" TEXT NOT NULL,
      "holdUntil" TEXT
    );
    CREATE TABLE "WalletReleaseWorkerState" (
      "id" TEXT PRIMARY KEY,
      "cursorHoldUntil" TEXT,
      "cursorId" TEXT,
      "updatedAt" TEXT NOT NULL
    );
  `);
  const DB = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            all: async <T>() => ({
              results: sqlite.prepare(sql).all(...(values as never[])) as T[],
            }),
            first: async <T>() =>
              (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null,
            run: async () => sqlite.prepare(sql).run(...(values as never[])),
          };
        },
      };
    },
  };
  return { sqlite, DB };
}

async function scheduledRun(DB: ReturnType<typeof makeD1>["DB"]) {
  let work: Promise<unknown> | undefined;
  worker.scheduled(
    { scheduledTime: Date.parse("2026-10-30T12:00:00.000Z") },
    { DB } as any,
    { waitUntil: (promise) => { work = promise; } } as any
  );
  await work;
}

describe("wallet release worker safety pause", () => {
  it("does not query D1 or release legacy PREPAY escrow", async () => {
    const prepare = vi.fn(() => {
      throw new Error("paused worker must not query D1");
    });
    const batch = vi.fn(async () => {
      throw new Error("paused worker must not batch D1 writes");
    });
    const DB = { prepare, batch };

    await scheduledRun(DB as any);

    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("returns no release work for any scheduled tick", async () => {
    const prepare = vi.fn();
    const batch = vi.fn();
    const DB = { prepare, batch };

    await scheduledRun(DB as any);

    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });
});
