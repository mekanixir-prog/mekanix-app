// @vitest-environment node
/**
 * Isolated journal-posting adapter contract tests.
 * Tables are test-owned: no Prisma schema, migration, production writer or
 * money-movement path is changed. The D1 case uses node:sqlite batch emulation,
 * not a remote Cloudflare D1 binding.
 */
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

type Line = { accountId: string; side: "DEBIT" | "CREDIT"; amount: number; sourceId: string };
type Draft = { id: string; sourceId: string; idempotencyKey: string; fingerprint: string; lines: Line[] };
type Failure = "header" | "line1" | "line2" | "posted";
const runId = crypto.randomUUID().replace(/-/g, "");
const databaseUrl = process.env.DATABASE_URL || "";
const isPg = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const hasPrismaDb = isPg || databaseUrl.startsWith("file:");
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);

function makeDraft(label: string, amount = Number.MAX_SAFE_INTEGER): Draft {
  const sourceId = "receipt-" + runId + "-" + label;
  const lines: Line[] = [
    { accountId: "gateway-clearing", side: "DEBIT", amount, sourceId },
    { accountId: "customer-advance-liability", side: "CREDIT", amount, sourceId },
  ];
  return {
    id: "journal-" + runId + "-" + label,
    sourceId,
    idempotencyKey: "journal-adapter:" + runId + ":" + label,
    fingerprint: JSON.stringify({ sourceId, lines }),
    lines,
  };
}
function validate(input: Draft) {
  if (!input.sourceId.trim() || !input.idempotencyKey.trim() || input.lines.length < 2) throw new Error("INVALID_DRAFT");
  let debit = BigInt(0);
  let credit = BigInt(0);
  for (const line of input.lines) {
    if (!line.accountId.trim() || !line.sourceId.trim() || !Number.isSafeInteger(line.amount) || line.amount <= 0) throw new Error("INVALID_LINE");
    if (line.side === "DEBIT") debit += BigInt(line.amount);
    else if (line.side === "CREDIT") credit += BigInt(line.amount);
    else throw new Error("INVALID_SIDE");
  }
  if (debit > maxSafe || credit > maxSafe || debit !== credit) throw new Error("INVALID_TOTALS");
  return { debit, credit };
}
const schemaSql =
  'CREATE TABLE "JournalTestHeader" (' +
  '"id" TEXT PRIMARY KEY, "sourceId" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL UNIQUE, ' +
  '"fingerprint" TEXT NOT NULL, "status" TEXT NOT NULL, "debitTotal" INTEGER NOT NULL, "creditTotal" INTEGER NOT NULL);' +
  'CREATE TABLE "JournalTestLine" (' +
  '"id" TEXT PRIMARY KEY, "journalId" TEXT NOT NULL REFERENCES "JournalTestHeader"("id") ON DELETE CASCADE, ' +
  '"ordinal" INTEGER NOT NULL, "accountId" TEXT NOT NULL, "side" TEXT NOT NULL, "amount" INTEGER NOT NULL, ' +
  '"sourceId" TEXT NOT NULL, UNIQUE("journalId","ordinal"));';

function makeD1(failAfter?: number) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON;");
  sqlite.exec(schemaSql);
  const d1 = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) { return { sql, values }; } };
    },
    async batch(statements: Array<{ sql: string; values: unknown[] }>) {
      const results: Array<{ meta: { changes: number } }> = [];
      sqlite.exec("BEGIN");
      try {
        statements.forEach((statement, index) => {
          const result = sqlite.prepare(statement.sql).run(...(statement.values as never[]));
          results.push({ meta: { changes: Number(result.changes) } });
          if (failAfter === index + 1) throw new Error("INJECTED_AFTER_WRITE_" + (index + 1));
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
async function postD1(d1: ReturnType<typeof makeD1>["d1"], input: Draft) {
  const totals = validate(input);
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const add = (sql: string, ...values: unknown[]) => statements.push({ sql, values });
  add('INSERT INTO "JournalTestHeader" ("id","sourceId","idempotencyKey","fingerprint","status","debitTotal","creditTotal") VALUES (?,?,?,? ,\'DRAFT\',?,?) ON CONFLICT("idempotencyKey") DO NOTHING',
    input.id,input.sourceId,input.idempotencyKey,input.fingerprint,totals.debit,totals.credit);
  input.lines.forEach((line,index)=>add(
    'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "JournalTestHeader" WHERE "id"=? AND "fingerprint"=? AND "status"=\'DRAFT\')',
    input.id+":line:"+index,input.id,index,line.accountId,line.side,BigInt(line.amount),line.sourceId,input.id,input.fingerprint));
  add('UPDATE "JournalTestHeader" SET "status"=\'POSTED\' WHERE "id"=? AND "fingerprint"=? AND "status"=\'DRAFT\' AND (SELECT COUNT(*) FROM "JournalTestLine" WHERE "journalId"=?)=?',
    input.id,input.fingerprint,input.id,input.lines.length);
  const results = await d1.batch(statements);
  return results[0]?.meta.changes === 1;
}

type RawTx = {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};
type RawDb = RawTx & { $transaction<T>(fn: (tx: RawTx) => Promise<T>): Promise<T>; $disconnect(): Promise<void> };
function marks(count: number, postgres: boolean) {
  return Array.from({ length: count }, (_, i) => postgres ? "$" + (i + 1) : "?").join(",");
}
async function ensurePrismaTables(db: RawDb, postgres: boolean) {
  const integer = postgres ? "BIGINT" : "INTEGER";
  await db.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS "JournalTestHeader" ("id" TEXT PRIMARY KEY,"sourceId" TEXT NOT NULL,"idempotencyKey" TEXT NOT NULL UNIQUE,"fingerprint" TEXT NOT NULL,"status" TEXT NOT NULL,"debitTotal" ' + integer + ' NOT NULL,"creditTotal" ' + integer + ' NOT NULL)');
  await db.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS "JournalTestLine" ("id" TEXT PRIMARY KEY,"journalId" TEXT NOT NULL REFERENCES "JournalTestHeader"("id") ON DELETE CASCADE,"ordinal" INTEGER NOT NULL,"accountId" TEXT NOT NULL,"side" TEXT NOT NULL,"amount" ' + integer + ' NOT NULL,"sourceId" TEXT NOT NULL,UNIQUE("journalId","ordinal"))');
}
async function postPrisma(db: RawDb, input: Draft, postgres: boolean, fail?: Failure): Promise<boolean> {
  const totals = validate(input);
  return db.$transaction(async tx => {
    const headerValues = [input.id,input.sourceId,input.idempotencyKey,input.fingerprint,totals.debit,totals.credit];
    const inserted = await tx.$executeRawUnsafe(
      'INSERT INTO "JournalTestHeader" ("id","sourceId","idempotencyKey","fingerprint","status","debitTotal","creditTotal") VALUES (' +
      marks(4,postgres) + ',\'DRAFT\',' + (postgres ? "$5,$6" : "?,?") + ') ON CONFLICT("idempotencyKey") DO NOTHING',
      ...headerValues);
    if (fail === "header") throw new Error("INJECTED_AFTER_HEADER");
    const p = (n: number) => postgres ? "$" + n : "?";
    const existing = await tx.$queryRawUnsafe<Array<{fingerprint:string;status:string}>>(
      'SELECT "fingerprint","status" FROM "JournalTestHeader" WHERE "idempotencyKey"=' + p(1),input.idempotencyKey);
    if (!existing[0] || existing[0].fingerprint !== input.fingerprint) throw new Error("IDEMPOTENCY_CONFLICT");
    if (inserted === 0) {
      if (existing[0].status !== "POSTED") throw new Error("INCOMPLETE_JOURNAL");
      return false;
    }
    for (let i=0;i<input.lines.length;i++) {
      const line=input.lines[i];
      await tx.$executeRawUnsafe(
        'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") VALUES (' + marks(7,postgres) + ')',
        input.id+":line:"+i,input.id,i,line.accountId,line.side,BigInt(line.amount),line.sourceId);
      if (fail === (i === 0 ? "line1" : "line2")) throw new Error("INJECTED_AFTER_LINE");
    }
    const updated = await tx.$executeRawUnsafe(
      'UPDATE "JournalTestHeader" SET "status"=\'POSTED\' WHERE "id"='+p(1)+' AND "fingerprint"='+p(2)+' AND "status"=\'DRAFT\' AND (SELECT COUNT(*) FROM "JournalTestLine" WHERE "journalId"='+p(3)+')='+p(4),
      input.id,input.fingerprint,input.id,input.lines.length);
    if (updated !== 1) throw new Error("POST_ASSERTION_FAILED");
    if (fail === "posted") throw new Error("INJECTED_AFTER_POSTED");
    return true;
  });
}
async function prismaCounts(db: RawDb, input: Draft, postgres: boolean) {
  const p = postgres ? "$1" : "?";
  const headers = await db.$queryRawUnsafe<Array<{count:bigint|number}>>(
    'SELECT COUNT(*) AS "count" FROM "JournalTestHeader" WHERE "idempotencyKey"='+p,input.idempotencyKey);
  const lines = await db.$queryRawUnsafe<Array<{count:bigint|number}>>(
    'SELECT COUNT(*) AS "count" FROM "JournalTestLine" WHERE "journalId" IN (SELECT "id" FROM "JournalTestHeader" WHERE "idempotencyKey"='+p+')',input.idempotencyKey);
  return { headers:Number(headers[0].count), lines:Number(lines[0].count) };
}
const prisma = new PrismaClient() as unknown as RawDb;

describe("D1-compatible SQLite batch harness",()=>{
  const opened:DatabaseSync[]=[];
  afterEach(()=>{for(const db of opened.splice(0))db.close();});
  it("writes safe-integer IRR rows and makes duplicate delivery a no-op",async()=>{
    const {sqlite,d1}=makeD1();opened.push(sqlite);const input=makeDraft("d1-exact");
    expect(await postD1(d1,input)).toBe(true);expect(await postD1(d1,input)).toBe(false);
    expect(sqlite.prepare('SELECT "amount" FROM "JournalTestLine" ORDER BY "ordinal"').all())
      .toEqual([{amount:Number.MAX_SAFE_INTEGER},{amount:Number.MAX_SAFE_INTEGER}]);
    expect(sqlite.prepare('SELECT "status" FROM "JournalTestHeader"').get()).toEqual({status:"POSTED"});
  });
  it("returns one winner for concurrent duplicate calls in the serialized batch harness",async()=>{
    const {sqlite,d1}=makeD1();opened.push(sqlite);const input=makeDraft("d1-concurrent",4294967296);
    const results=await Promise.all(Array.from({length:20},()=>postD1(d1,input)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "JournalTestLine"').get()).toEqual({count:2});
  });
  it.each([1,2,3,4])("rolls back all batch writes when statement %i fails after execution",async n=>{
    const {sqlite,d1}=makeD1(n);opened.push(sqlite);
    await expect(postD1(d1,makeDraft("d1-failure-"+n))).rejects.toThrow("INJECTED_AFTER_WRITE_"+n);
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "JournalTestHeader"').get()).toEqual({count:0});
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "JournalTestLine"').get()).toEqual({count:0});
  });
});

describe.skipIf(!hasPrismaDb)("Prisma SQLite/PostgreSQL transaction adapter",()=>{
  beforeAll(async()=>ensurePrismaTables(prisma,isPg));
  afterAll(async()=>{
    try {
      const cleanupParam = isPg ? "$1" : "?";
      await prisma.$executeRawUnsafe('DELETE FROM "JournalTestLine" WHERE "journalId" IN (SELECT "id" FROM "JournalTestHeader" WHERE "idempotencyKey" LIKE ' + cleanupParam + ')',"journal-adapter:"+runId+":%");
      await prisma.$executeRawUnsafe('DELETE FROM "JournalTestHeader" WHERE "idempotencyKey" LIKE ' + cleanupParam,"journal-adapter:"+runId+":%");
    } finally { await prisma.$disconnect(); }
  });
  it("stores exact safe-integer IRR amounts beyond 32-bit and treats replay as no-op",async()=>{
    const input=makeDraft("prisma-exact");
    expect(await postPrisma(prisma,input,isPg)).toBe(true);
    expect(await postPrisma(prisma,input,isPg)).toBe(false);
    expect(await prismaCounts(prisma,input,isPg)).toEqual({headers:1,lines:2});
    const p=isPg?"$1":"?";
    const rows=await prisma.$queryRawUnsafe<Array<{amount:bigint|number}>>(
      'SELECT "amount" FROM "JournalTestLine" WHERE "journalId"='+p+' ORDER BY "ordinal"',input.id);
    expect(BigInt(rows[0].amount)).toBe(maxSafe);
  });
  it("rejects a conflicting payload that reuses an idempotency key",async()=>{
    const input=makeDraft("prisma-conflict",400);
    expect(await postPrisma(prisma,input,isPg)).toBe(true);
    await expect(postPrisma(prisma,{...input,sourceId:input.sourceId+"-different",fingerprint:input.fingerprint+"-different"},isPg)).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    expect(await prismaCounts(prisma,input,isPg)).toEqual({headers:1,lines:2});
  });
  it.each(["header","line1","line2","posted"] as Failure[])("rolls back after injected failure at %s",async point=>{
    const input=makeDraft("prisma-failure-"+point,700);
    await expect(postPrisma(prisma,input,isPg,point)).rejects.toThrow("INJECTED");
    expect(await prismaCounts(prisma,input,isPg)).toEqual({headers:0,lines:0});
  });
  it("allows one posting across concurrent duplicate retries",async()=>{
    const input=makeDraft("prisma-concurrent",4294967296);
    const results=await Promise.all(Array.from({length:12},()=>postPrisma(prisma,input,isPg)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prismaCounts(prisma,input,isPg)).toEqual({headers:1,lines:2});
  });
});
