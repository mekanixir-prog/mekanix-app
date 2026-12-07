// @vitest-environment node
/**
 * Test-only generated Prisma model round-trip against PostgreSQL CI.
 * The probe table is created and removed by this test; no app migration.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Probe = { id: string; amountIrr: bigint; idempotencyKey: string };
type ProbeClient = {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  prismaPostgresBigIntProbe: {
    create(args: { data: Probe }): Promise<Probe>;
    findUnique(args: { where: { id: string } }): Promise<Probe | null>;
  };
  $disconnect(): Promise<void>;
};

const loadGeneratedClient = createRequire(import.meta.url);
const databaseUrl = process.env.DATABASE_URL || "";
const isPostgres = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const runId = crypto.randomUUID().replace(/-/g, "");
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
const prisma = isPostgres
  ? new (loadGeneratedClient(
      resolve(process.cwd(), "node_modules/.prisma/prisma-postgresql-bigint")
    ) as { PrismaClient: new () => ProbeClient }).PrismaClient()
  : null;

function requirePostgresClient(): ProbeClient {
  if (!prisma) throw new Error("POSTGRES_TEST_CLIENT_NOT_AVAILABLE");
  return prisma;
}

describe.skipIf(!isPostgres)("generated Prisma BigInt model on PostgreSQL", () => {
  beforeAll(async () => {
    await requirePostgresClient().$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS "PrismaPostgresBigIntProbe" (' +
      '"id" TEXT PRIMARY KEY, "amountIrr" BIGINT NOT NULL, "idempotencyKey" TEXT NOT NULL UNIQUE)'
    );
  });

  afterAll(async () => {
    try {
      await requirePostgresClient().$executeRawUnsafe(
        'DELETE FROM "PrismaPostgresBigIntProbe" WHERE "id" LIKE $1',
        "pg-bigint:" + runId + ":%"
      );
    } finally {
      await prisma?.$disconnect();
    }
  });

  it("round-trips the maximum safe IRR integer as a JavaScript bigint", async () => {
    const id = "pg-bigint:" + runId + ":max-safe";
    const idempotencyKey = "pg-bigint-idem:" + runId + ":max-safe";
    const db = requirePostgresClient();
    const created = await db.prismaPostgresBigIntProbe.create({
      data: { id, amountIrr: maxSafe, idempotencyKey },
    });
    expect(typeof created.amountIrr).toBe("bigint");
    expect(created.amountIrr).toBe(maxSafe);

    const readBack = await db.prismaPostgresBigIntProbe.findUnique({ where: { id } });
    expect(readBack?.amountIrr).toBe(maxSafe);
    expect(typeof readBack?.amountIrr).toBe("bigint");
  });

  it("preserves values above the 32-bit integer range exactly", async () => {
    const id = "pg-bigint:" + runId + ":above-int32";
    const value = BigInt("4294967296");
    const db = requirePostgresClient();
    const created = await db.prismaPostgresBigIntProbe.create({
      data: {
        id,
        amountIrr: value,
        idempotencyKey: "pg-bigint-idem:" + runId + ":above-int32",
      },
    });
    expect(created.amountIrr).toBe(value);
    const readBack = await db.prismaPostgresBigIntProbe.findUnique({ where: { id } });
    expect(readBack?.amountIrr).toBe(value);
  });

  it("enforces the generated model's unique idempotency key", async () => {
    const key = "pg-bigint-idem:" + runId + ":duplicate";
    const db = requirePostgresClient();
    await db.prismaPostgresBigIntProbe.create({
      data: { id: "pg-bigint:" + runId + ":first", amountIrr: BigInt(100), idempotencyKey: key },
    });
    await expect(
      prisma.prismaPostgresBigIntProbe.create({
        data: { id: "pg-bigint:" + runId + ":second", amountIrr: BigInt(200), idempotencyKey: key },
      })
    ).rejects.toMatchObject({ code: "P2002" });
  });
});
