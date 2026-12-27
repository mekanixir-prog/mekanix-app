// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getD1Binding: vi.fn() }));
vi.mock("@/lib/idempotency", () => ({ getD1Binding: mocks.getD1Binding }));

import { createCarePackageWithAudit } from "@/lib/admin-audit-atomic";

type BoundStatement = { sql: string; values: unknown[] };

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE "ServicePackage" (
      "id" TEXT PRIMARY KEY,
      "financialUnitStatus" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "nameFa" TEXT NOT NULL,
      "description" TEXT,
      "category" TEXT NOT NULL,
      "basePrice" INTEGER NOT NULL,
      "active" INTEGER NOT NULL,
      "version" TEXT NOT NULL,
      "order" INTEGER NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE "AuditLog" (
      "id" TEXT PRIMARY KEY,
      "adminId" TEXT,
      "action" TEXT NOT NULL,
      "entity" TEXT NOT NULL,
      "entityId" TEXT,
      "before" TEXT,
      "after" TEXT,
      "ipAddress" TEXT,
      "userAgent" TEXT,
      "createdAt" TEXT NOT NULL
    );
  `);

  const d1 = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return { sql, values };
        },
      };
    },
    async batch(statements: BoundStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(({ sql, values }) => {
          const statement = sqlite.prepare(sql);
          if (/^\s*SELECT/i.test(sql)) {
            statement.get(...(values as never[]));
            return { meta: { changes: 0 } };
          }
          const normalizedValues = values.map((value) =>
            typeof value === "boolean" ? Number(value) : value ?? null
          );
          const result = statement.run(...(normalizedValues as never[]));
          return { meta: { changes: Number(result.changes) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sqlite, d1 };
}

const actor = { id: "admin-1", role: "ADMIN" };
const req = new Request("https://mekanix.test/api/admin/care/packages", {
  headers: { "cf-connecting-ip": "198.51.100.27", "user-agent": "Vitest" },
});
const input = {
  name: "Fleet Care",
  nameFa: "نگهداری ناوگان",
  description: null,
  category: "HEAVY",
  basePrice: 1000,
  order: 1,
};

describe("admin audit D1 SQLite atomicity", () => {
  const databases: DatabaseSync[] = [];
  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("commits the CARE package and its audit event in one batch", async () => {
    const { sqlite, d1 } = makeD1();
    databases.push(sqlite);
    mocks.getD1Binding.mockResolvedValue(d1);
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const prisma = {
      servicePackage: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
      },
    };

    const created = await createCarePackageWithAudit(prisma as never, input, actor, req);

    expect(created.id).toBeTruthy();
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "ServicePackage"').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "AuditLog"').get()).toEqual({ count: 1 });
  });

  it("rolls back the package when the D1 audit insert fails", async () => {
    const { sqlite, d1 } = makeD1();
    databases.push(sqlite);
    sqlite.exec(`
      CREATE TRIGGER "reject_audit_insert"
      BEFORE INSERT ON "AuditLog"
      BEGIN
        SELECT RAISE(ABORT, 'audit insert blocked');
      END;
    `);
    mocks.getD1Binding.mockResolvedValue(d1);
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const prisma = {
      servicePackage: {
        findUnique: vi.fn(async () => ({ id: "unexpected" })),
      },
    };

    await expect(createCarePackageWithAudit(prisma as never, input, actor, req))
      .rejects.toThrow("audit insert blocked");

    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "ServicePackage"').get()).toEqual({ count: 0 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "AuditLog"').get()).toEqual({ count: 0 });
    expect(prisma.servicePackage.findUnique).not.toHaveBeenCalled();
  });
});
