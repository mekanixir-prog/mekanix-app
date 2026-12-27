// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDbForLib } from "@/lib/db-access";

const postgresConfigured = process.env.DATABASE_URL?.startsWith("postgresql://") ?? false;
const migrationSql = readFileSync(
  new URL("../../prisma/migrations-postgresql/20261126000000_canonicalize_mechanic_application_phones/migration.sql", import.meta.url),
  "utf8",
);
const updateMarker = "\n\nWITH compacted AS (";
const updateStart = migrationSql.indexOf(updateMarker);
if (updateStart < 0) throw new Error("Could not locate canonical phone migration UPDATE statement");
const preflightSql = migrationSql.slice(0, updateStart).trim();
const updateBodyStart = updateStart + 2;
const updateEndMarker = "\n\n-- MechanicApplication_phone_key";
const updateEnd = migrationSql.indexOf(updateEndMarker, updateBodyStart);
if (updateEnd < 0) throw new Error("Could not locate end of canonical phone migration UPDATE statement");
const updateSql = migrationSql.slice(updateBodyStart, updateEnd).trim();

describe.skipIf(!postgresConfigured)("canonical mechanic application phone migration — PostgreSQL", () => {
  let db: Awaited<ReturnType<typeof getDbForLib>> | null = null;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "test");
    db = await getDbForLib();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  async function createFixtureTable(tx: any, rows: Array<{ id: string; phone: string }>) {
    // A temp table shadows the real model table for this transaction only.
    // No application or production rows are read or modified by this test.
    await tx.$executeRawUnsafe(`
      CREATE TEMP TABLE "MechanicApplication" (
        "id" TEXT PRIMARY KEY,
        "phone" TEXT NOT NULL
      ) ON COMMIT DROP
    `);
    await tx.$executeRawUnsafe(
      'CREATE UNIQUE INDEX "MechanicApplication_phone_key" ON "MechanicApplication" ("phone")',
    );
    for (const row of rows) {
      await tx.$executeRawUnsafe(
        'INSERT INTO "MechanicApplication" ("id", "phone") VALUES ($1, $2)',
        row.id,
        row.phone,
      );
    }
  }

  it("canonicalizes legacy Iranian and +1 formats and keeps uniqueness on the stored identity", async () => {
    await db!.$transaction(async (tx) => {
      await createFixtureTable(tx, [
        { id: "space", phone: "0912 345 6789" },
        { id: "hyphen", phone: "+98-913-456-7890" },
        { id: "parentheses", phone: "(0914) 567-8901" },
        { id: "dots", phone: "+98.916.789.0123" },
        { id: "plus-one", phone: "+1 (415) 224-1180" },
      ]);

      await tx.$executeRawUnsafe(preflightSql);
      await tx.$executeRawUnsafe(updateSql);

      const rows = await tx.$queryRawUnsafe(
        'SELECT "id", "phone" FROM "MechanicApplication" ORDER BY "id"',
      ) as Array<{ id: string; phone: string }>;
      expect(rows).toEqual([
        { id: "dots", phone: "+989167890123" },
        { id: "hyphen", phone: "+989134567890" },
        { id: "parentheses", phone: "+989145678901" },
        { id: "plus-one", phone: "+14152241180" },
        { id: "space", phone: "+989123456789" },
      ]);

      await tx.$executeRawUnsafe("SAVEPOINT canonical_phone_unique_check");
      await expect(tx.$executeRawUnsafe(
        'INSERT INTO "MechanicApplication" ("id", "phone") VALUES ($1, $2)',
        "duplicate",
        "+989123456789",
      )).rejects.toThrow();
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT canonical_phone_unique_check");
    });
  });

  it("rejects canonical collisions before modifying any legacy row", async () => {
    await db!.$transaction(async (tx) => {
      await createFixtureTable(tx, [
        { id: "canonical", phone: "+989121234567" },
        { id: "dotted-legacy", phone: "+98.912.123.4567" },
      ]);

      await tx.$executeRawUnsafe("SAVEPOINT canonical_phone_collision_preflight");
      await expect(tx.$executeRawUnsafe(preflightSql))
        .rejects.toThrow(/Duplicate canonical MechanicApplication phone identities/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT canonical_phone_collision_preflight");

      const rows = await tx.$queryRawUnsafe(
        'SELECT "id", "phone" FROM "MechanicApplication" ORDER BY "id"',
      ) as Array<{ id: string; phone: string }>;
      expect(rows).toEqual([
        { id: "canonical", phone: "+989121234567" },
        { id: "dotted-legacy", phone: "+98.912.123.4567" },
      ]);
    });
  });
});
