// @vitest-environment node
/**
 * PostgreSQL parity probe for Posting Envelope V2 journal + outbox atomicity.
 * All tables are test-owned and created directly by this test; no app schema,
 * migration, production writer, or money-movement route is exercised.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  canonicalizePostingEnvelopeV2,
  deriveOutboxEventKeyV2,
  derivePostingKeyV2,
  type PostingEnvelopeV2,
} from "@/lib/finance/posting-envelope-v2";
import {
  postPostingEnvelopeV2,
  type PostingEnvelopeV2Adapter,
  type PostingEnvelopeV2Guards,
  type PostingGuardKind,
  type PostingGuardProof,
  type PostingGuardResult,
} from "@/lib/finance/posting-envelope-v2-service";

const databaseUrl = process.env.DATABASE_URL || "";
const isPostgres = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const runId = randomUUID().replace(/-/g, "");
const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);

type RawTx = {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};
type RawDb = RawTx & {
  $transaction<T>(fn: (tx: RawTx) => Promise<T>): Promise<T>;
  $disconnect(): Promise<void>;
};

const prisma = new PrismaClient() as unknown as RawDb;

function makeEnvelope(label: string, amountIrr = "9007199254740991"): PostingEnvelopeV2 {
  const sourceEventKey = "source-event:" + runId + ":" + label;
  const postingKey = derivePostingKeyV2(sourceEventKey);
  const firstType = "SETTLEMENT_POSTED";
  const secondType = "TECHNICIAN_ALLOCATION_READY";
  return {
    envelopeVersion: 2,
    canonicalSchemaVersion: 2,
    posting: {
      postingKey,
      sourceEventKey,
      eventType: "INVOICE_SETTLEMENT",
      source: {
        type: "InvoiceSnapshot",
        id: "invoice-" + runId + "-" + label,
        versionOrSnapshotId: "snapshot-" + runId + "-" + label + "-v1",
      },
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      policy: {
        policyId: "settlement-policy",
        policyVersionId: "settlement-policy-v3",
        policyContentDigest: "sha256:approved-policy-digest",
      },
      reversalOfJournalId: null,
    },
    journal: {
      lines: [
        {
          lineNumber: 1,
          accountCode: "GATEWAY_CLEARING",
          side: "DEBIT",
          amountIrr,
          sourceRecordType: "PaymentReceipt",
          sourceRecordId: "receipt-" + runId + "-" + label,
        },
        {
          lineNumber: 2,
          accountCode: "INVOICE_SETTLEMENT_CLEARING",
          side: "CREDIT",
          amountIrr,
          sourceRecordType: "PaymentReceipt",
          sourceRecordId: "receipt-" + runId + "-" + label,
        },
      ],
    },
    outbox: [
      {
        eventKey: deriveOutboxEventKeyV2(postingKey, 0, firstType, 1),
        eventType: firstType,
        eventSchemaVersion: 1,
        aggregateType: "Invoice",
        aggregateId: "invoice-" + runId + "-" + label,
        payload: { amountIrr, journalRef: "journal-" + label },
      },
      {
        eventKey: deriveOutboxEventKeyV2(postingKey, 1, secondType, 1),
        eventType: secondType,
        eventSchemaVersion: 1,
        aggregateType: "Settlement",
        aggregateId: "settlement-" + runId + "-" + label,
        payload: { allocationRef: "allocation-" + label },
      },
    ],
  };
}

async function ensureTables(db: RawDb) {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PostingV2TestHeader" (
      "id" TEXT PRIMARY KEY,
      "postingKey" TEXT NOT NULL UNIQUE,
      "sourceEventKey" TEXT NOT NULL UNIQUE,
      "fingerprint" TEXT NOT NULL,
      "postingToken" TEXT NOT NULL,
      "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT','POSTED')),
      "debitTotal" BIGINT NOT NULL,
      "creditTotal" BIGINT NOT NULL
    )`);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PostingV2TestLine" (
      "id" TEXT PRIMARY KEY,
      "journalId" TEXT NOT NULL REFERENCES "PostingV2TestHeader"("id") ON DELETE CASCADE,
      "ordinal" INTEGER NOT NULL,
      "accountCode" TEXT NOT NULL,
      "side" TEXT NOT NULL CHECK ("side" IN ('DEBIT','CREDIT')),
      "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0),
      "sourceRecordType" TEXT NOT NULL,
      "sourceRecordId" TEXT NOT NULL,
      UNIQUE ("journalId","ordinal")
    )`);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PostingV2TestOutbox" (
      "id" TEXT PRIMARY KEY,
      "journalId" TEXT NOT NULL REFERENCES "PostingV2TestHeader"("id") ON DELETE CASCADE,
      "eventOrdinal" INTEGER NOT NULL,
      "eventKey" TEXT NOT NULL UNIQUE,
      "eventType" TEXT NOT NULL,
      "eventSchemaVersion" INTEGER NOT NULL CHECK ("eventSchemaVersion" >= 1),
      "aggregateType" TEXT NOT NULL,
      "aggregateId" TEXT NOT NULL,
      "payloadJson" TEXT NOT NULL,
      "deliveryStatus" TEXT NOT NULL CHECK ("deliveryStatus" IN ('PENDING','DELIVERED','FAILED')),
      UNIQUE ("journalId","eventOrdinal")
    )`);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PostingV2TestGuardRevision" (
      "runId" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "subjectKey" TEXT NOT NULL,
      "revision" TEXT NOT NULL,
      PRIMARY KEY ("runId","kind","subjectKey")
    )`);
}

async function postEnvelope(
  db: RawDb,
  envelope: PostingEnvelopeV2,
  failAfter?: number,
  guardProofs: PostingGuardProof[] = [],
  afterGuardLocks?: () => Promise<void>,
): Promise<boolean> {
  const canonicalized = canonicalizePostingEnvelopeV2(envelope);
  if (!canonicalized.ok) throw new Error("INVALID_ENVELOPE:" + canonicalized.code);
  const fingerprint = canonicalized.canonical;
  envelope = JSON.parse(fingerprint) as PostingEnvelopeV2;
  const journalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);
  if (envelope.posting.reversalOfJournalId === journalId) {
    throw new Error("REVERSAL_SELF_REFERENCE");
  }
  const postingToken = randomUUID();
  const totals = envelope.journal.lines.reduce((acc, line) => {
    const amount = BigInt(line.amountIrr);
    if (line.side === "DEBIT") acc.debit += amount;
    else acc.credit += amount;
    return acc;
  }, { debit: BigInt(0), credit: BigInt(0) });
  const expectedWrites = 1 + envelope.journal.lines.length + envelope.outbox.length + 1;
  if (failAfter !== undefined && (!Number.isInteger(failAfter) || failAfter < 1 || failAfter > expectedWrites)) {
    throw new Error("INVALID_FAILURE_POINT");
  }

  return db.$transaction(async (tx) => {
    // Test-only adapter conformance check: every opaque proof revision is
    // re-read under the same transaction before any journal/outbox write.
    for (const proof of guardProofs) {
      const current = await tx.$queryRawUnsafe<Array<{ revision: string }>>(
        'SELECT "revision" FROM "PostingV2TestGuardRevision" WHERE "runId"=$1 AND "kind"=$2 AND "subjectKey"=$3 FOR SHARE',
        runId, proof.kind, proof.subjectKey,
      );
      if (!current[0] || current[0].revision !== proof.revision) {
        throw new Error("GUARD_PROOF_STALE");
      }
    }
    // Test synchronization hook: pause only after every revision row is locked.
    if (afterGuardLocks) await afterGuardLocks();

    let boundary = 0;
    const maybeFail = () => {
      boundary += 1;
      if (failAfter === boundary) throw new Error("INJECTED_AFTER_WRITE_" + boundary);
    };

    const inserted = await tx.$executeRawUnsafe(
      'INSERT INTO "PostingV2TestHeader" ("id","postingKey","sourceEventKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES ($1,$2,$3,$4,$5,\'DRAFT\',$6,$7) ON CONFLICT DO NOTHING',
      journalId, envelope.posting.postingKey, envelope.posting.sourceEventKey,
      fingerprint, postingToken, totals.debit, totals.credit,
    );
    maybeFail();

    const existing = await tx.$queryRawUnsafe<Array<{
      id: string; fingerprint: string; status: string;
    }>>(
      'SELECT "id","fingerprint","status" FROM "PostingV2TestHeader" WHERE "postingKey"=$1 FOR UPDATE',
      envelope.posting.postingKey,
    );
    if (!existing[0] || existing[0].fingerprint !== fingerprint) {
      throw new Error("IDEMPOTENCY_CONFLICT");
    }
    if (inserted === 0) {
      if (existing[0].status !== "POSTED") throw new Error("INCOMPLETE_EXISTING");
      if (existing[0].id !== journalId) throw new Error("PERSISTED_INVARIANT_VIOLATION");

      const persistedLines = await tx.$queryRawUnsafe<Array<{
        ordinal: number;
        accountCode: string;
        side: string;
        amountIrr: bigint | number | string;
        sourceRecordType: string;
        sourceRecordId: string;
      }>>(
        'SELECT "ordinal","accountCode","side","amountIrr","sourceRecordType","sourceRecordId" FROM "PostingV2TestLine" WHERE "journalId"=$1 ORDER BY "ordinal" ASC',
        journalId,
      );
      const linesMatch = persistedLines.length === envelope.journal.lines.length &&
        persistedLines.every((row, index) => {
          const expected = envelope.journal.lines[index];
          return row.ordinal === index &&
            row.accountCode === expected.accountCode &&
            row.side === expected.side &&
            BigInt(row.amountIrr.toString()) === BigInt(expected.amountIrr) &&
            row.sourceRecordType === expected.sourceRecordType &&
            row.sourceRecordId === expected.sourceRecordId;
        });

      const persistedOutbox = await tx.$queryRawUnsafe<Array<{
        eventOrdinal: number;
        eventKey: string;
        eventType: string;
        eventSchemaVersion: number;
        aggregateType: string;
        aggregateId: string;
        payloadJson: string;
      }>>(
        'SELECT "eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadJson" FROM "PostingV2TestOutbox" WHERE "journalId"=$1 ORDER BY "eventOrdinal" ASC',
        journalId,
      );
      const outboxMatches = persistedOutbox.length === envelope.outbox.length &&
        persistedOutbox.every((row, index) => {
          const expected = envelope.outbox[index];
          return row.eventOrdinal === index &&
            row.eventKey === expected.eventKey &&
            row.eventType === expected.eventType &&
            row.eventSchemaVersion === expected.eventSchemaVersion &&
            row.aggregateType === expected.aggregateType &&
            row.aggregateId === expected.aggregateId &&
            row.payloadJson === JSON.stringify(expected.payload);
        });
      if (!linesMatch || !outboxMatches) {
        throw new Error("PERSISTED_INVARIANT_VIOLATION");
      }
      return false;
    }

    for (const [ordinal, line] of envelope.journal.lines.entries()) {
      await tx.$executeRawUnsafe(
        'INSERT INTO "PostingV2TestLine" ("id","journalId","ordinal","accountCode","side","amountIrr","sourceRecordType","sourceRecordId") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        journalId + ":line:" + ordinal, journalId, ordinal, line.accountCode,
        line.side, BigInt(line.amountIrr), line.sourceRecordType, line.sourceRecordId,
      );
      maybeFail();
    }

    // Verify the exact persisted lines before the conditional POSTED transition.
    const persistedLines = await tx.$queryRawUnsafe<Array<{
      lineCount: bigint | number; debitTotal: { toString(): string }; creditTotal: { toString(): string };
    }>>(
      'SELECT COUNT(*) AS "lineCount", COALESCE(SUM(CASE WHEN "side"=\'DEBIT\' THEN "amountIrr" ELSE 0 END),0) AS "debitTotal", COALESCE(SUM(CASE WHEN "side"=\'CREDIT\' THEN "amountIrr" ELSE 0 END),0) AS "creditTotal" FROM "PostingV2TestLine" WHERE "journalId"=$1',
      journalId,
    );
    if (
      Number(persistedLines[0].lineCount) !== envelope.journal.lines.length ||
      BigInt(persistedLines[0].debitTotal.toString()) !== totals.debit ||
      BigInt(persistedLines[0].creditTotal.toString()) !== totals.credit
    ) {
      throw new Error("LINE_ASSERTION_FAILED");
    }

    const updated = await tx.$executeRawUnsafe(
      'UPDATE "PostingV2TestHeader" SET "status"=\'POSTED\' WHERE "id"=$1 AND "fingerprint"=$2 AND "postingToken"=$3 AND "status"=\'DRAFT\' AND (SELECT COUNT(*) FROM "PostingV2TestLine" WHERE "journalId"=$1)=$4 AND (SELECT COALESCE(SUM(CASE WHEN "side"=\'DEBIT\' THEN "amountIrr" ELSE 0 END),0) FROM "PostingV2TestLine" WHERE "journalId"=$1)=$5 AND (SELECT COALESCE(SUM(CASE WHEN "side"=\'CREDIT\' THEN "amountIrr" ELSE 0 END),0) FROM "PostingV2TestLine" WHERE "journalId"=$1)=$6',
      journalId, fingerprint, postingToken, envelope.journal.lines.length, totals.debit, totals.credit,
    );
    if (updated !== 1) throw new Error("POST_ASSERTION_FAILED");
    maybeFail();

    // Outbox rows are written after POSTED but before this same transaction
    // commits. Any outbox failure therefore rolls back the journal as well.
    for (const [ordinal, event] of envelope.outbox.entries()) {
      await tx.$executeRawUnsafe(
        'INSERT INTO "PostingV2TestOutbox" ("id","journalId","eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadJson","deliveryStatus") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,\'PENDING\')',
        journalId + ":outbox:" + ordinal, journalId, ordinal, event.eventKey,
        event.eventType, event.eventSchemaVersion, event.aggregateType,
        event.aggregateId, JSON.stringify(event.payload),
      );
      maybeFail();
    }
    return true;
  });
}

function proofResult(
  kind: PostingGuardKind,
  subjectKey: string,
): PostingGuardResult {
  return { ok: true, proof: { kind, subjectKey, revision: "registry-r1" } };
}

function makeDatabaseGuards(
  staleProofKind?: PostingGuardKind,
): PostingEnvelopeV2Guards {
  let staleProofInjected = false;
  const proofCache = new Map<string, PostingGuardResult>();
  const persistProof = async (
    kind: PostingGuardKind,
    subjectKey: string,
  ): Promise<PostingGuardResult> => {
    const cacheKey = kind + ":" + subjectKey;
    const cached = proofCache.get(cacheKey);
    if (cached) return cached;
    await prisma.$executeRawUnsafe(
      'INSERT INTO "PostingV2TestGuardRevision" ("runId","kind","subjectKey","revision") VALUES ($1,$2,$3,$4) ON CONFLICT ("runId","kind","subjectKey") DO UPDATE SET "revision"=EXCLUDED."revision"',
      runId, kind, subjectKey, "registry-r1",
    );
    if (staleProofKind === kind && !staleProofInjected) {
      await prisma.$executeRawUnsafe(
        'UPDATE "PostingV2TestGuardRevision" SET "revision"=$4 WHERE "runId"=$1 AND "kind"=$2 AND "subjectKey"=$3',
        runId, kind, subjectKey, "registry-r2",
      );
      staleProofInjected = true;
    }
    const proof = proofResult(kind, subjectKey);
    proofCache.set(cacheKey, proof);
    return proof;
  };

  return {
    validateEventType: async ({ eventType, sourceType }) =>
      persistProof("EVENT_TYPE", `${eventType}:${sourceType}`),
    validatePolicy: async ({ eventType, policy }) =>
      persistProof(
        "POLICY",
        policy
          ? `${policy.policyId}:${policy.policyVersionId}:${policy.policyContentDigest}`
          : `${eventType}:policy-neutral`,
      ),
    verifySourceSnapshot: async ({ sourceType, sourceId, versionOrSnapshotId, sourceEventKey }) =>
      persistProof(
        "SOURCE_SNAPSHOT",
        `${sourceType}:${sourceId}:${versionOrSnapshotId}:${sourceEventKey}`,
      ),
    validateAccountCode: async ({ line }) =>
      persistProof(
        "ACCOUNT",
        `${line.accountCode}`,
      ),
    validateOutboxEvent: async ({ event }) =>
      persistProof("OUTBOX_EVENT", event.eventType + ":v" + event.eventSchemaVersion),
    validateReversalTarget: async ({ reversalOfJournalId }) =>
      persistProof("REVERSAL_TARGET", reversalOfJournalId),
  };
}

function makeDatabaseAdapter(): PostingEnvelopeV2Adapter {
  return {
    post: async ({ envelope, guardProofs }) => {
      try {
        const created = await postEnvelope(prisma, envelope, undefined, guardProofs);
        return {
          status: created ? "POSTED" : "REPLAYED",
          journalId: "journal:" + encodeURIComponent(envelope.posting.postingKey),
        };
      } catch (error) {
        if (error instanceof Error && error.message === "GUARD_PROOF_STALE") {
          return { status: "REJECTED", code: "GUARD_PROOF_STALE" };
        }
        if (error instanceof Error && error.message === "REVERSAL_SELF_REFERENCE") {
          return { status: "REJECTED", code: "JOURNAL_ID_CONFLICT" };
        }
        if (error instanceof Error && error.message === "PERSISTED_INVARIANT_VIOLATION") {
          return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" };
        }
        throw error;
      }
    },
  };
}

async function counts(db: RawDb, postingKey: string) {
  const header = await db.$queryRawUnsafe<Array<{ count: bigint }>>(
    'SELECT COUNT(*) AS "count" FROM "PostingV2TestHeader" WHERE "postingKey"=$1', postingKey,
  );
  const lines = await db.$queryRawUnsafe<Array<{ count: bigint }>>(
    'SELECT COUNT(*) AS "count" FROM "PostingV2TestLine" WHERE "journalId" IN (SELECT "id" FROM "PostingV2TestHeader" WHERE "postingKey"=$1)', postingKey,
  );
  const outbox = await db.$queryRawUnsafe<Array<{ count: bigint }>>(
    'SELECT COUNT(*) AS "count" FROM "PostingV2TestOutbox" WHERE "journalId" IN (SELECT "id" FROM "PostingV2TestHeader" WHERE "postingKey"=$1)', postingKey,
  );
  return { headers: Number(header[0].count), lines: Number(lines[0].count), outbox: Number(outbox[0].count) };
}

describe.skipIf(!isPostgres)("Posting Envelope V2 PostgreSQL atomic journal + outbox", () => {
  beforeAll(async () => ensureTables(prisma));
  afterAll(async () => {
    try {
      await prisma.$executeRawUnsafe(
        'DELETE FROM "PostingV2TestHeader" WHERE "sourceEventKey" LIKE $1',
        "source-event:" + runId + ":%",
      );
      await prisma.$executeRawUnsafe(
        'DELETE FROM "PostingV2TestGuardRevision" WHERE "runId"=$1',
        runId,
      );
    } finally {
      await prisma.$disconnect();
    }
  });

  it("revalidates every guard proof revision inside the journal + outbox transaction", async () => {
    const envelope = makeEnvelope("guard-proof-fresh", "1400");
    const result = await postPostingEnvelopeV2(envelope, {
      guards: makeDatabaseGuards(),
      adapter: makeDatabaseAdapter(),
    });

    expect(result).toMatchObject({ ok: true, status: "POSTED" });
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({
      headers: 1,
      lines: 2,
      outbox: 2,
    });
  });

  it("holds guard revision row locks until the journal + outbox transaction commits", async () => {
    const envelope = makeEnvelope("guard-proof-lock-race", "1600");
    let signalLocksAcquired!: () => void;
    let releasePosting!: () => void;
    const locksAcquired = new Promise<void>((resolve) => { signalLocksAcquired = resolve; });
    const holdPosting = new Promise<void>((resolve) => { releasePosting = resolve; });

    const adapter: PostingEnvelopeV2Adapter = {
      post: async ({ envelope: candidate, guardProofs }) => {
        try {
          const created = await postEnvelope(
            prisma,
            candidate,
            undefined,
            guardProofs,
            async () => {
              signalLocksAcquired();
              await holdPosting;
            },
          );
          return {
            status: created ? "POSTED" : "REPLAYED",
            journalId: "journal:" + encodeURIComponent(candidate.posting.postingKey),
          };
        } catch (error) {
          if (error instanceof Error && error.message === "GUARD_PROOF_STALE") {
            return { status: "REJECTED", code: "GUARD_PROOF_STALE" };
          }
          throw error;
        }
      },
    };

    const posting = postPostingEnvelopeV2(envelope, {
      guards: makeDatabaseGuards(),
      adapter,
    });

    await locksAcquired;
    let concurrentUpdateError: unknown;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '250ms'");
        await tx.$executeRawUnsafe(
          'UPDATE "PostingV2TestGuardRevision" SET "revision"=$4 WHERE "runId"=$1 AND "kind"=$2 AND "subjectKey"=$3',
          runId,
          "EVENT_TYPE",
          "INVOICE_SETTLEMENT:InvoiceSnapshot",
          "registry-r2",
        );
      });
    } catch (error) {
      concurrentUpdateError = error;
    } finally {
      releasePosting();
    }

    const result = await posting;
    expect(String(concurrentUpdateError)).toMatch(/lock timeout|55P03/i);
    expect(result).toMatchObject({ ok: true, status: "POSTED" });

    const revision = await prisma.$queryRawUnsafe<Array<{ revision: string }>>(
      'SELECT "revision" FROM "PostingV2TestGuardRevision" WHERE "runId"=$1 AND "kind"=$2 AND "subjectKey"=$3',
      runId,
      "EVENT_TYPE",
      "INVOICE_SETTLEMENT:InvoiceSnapshot",
    );
    expect(revision[0]?.revision).toBe("registry-r1");
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({
      headers: 1,
      lines: 2,
      outbox: 2,
    });
  });

  it.each([
    "EVENT_TYPE",
    "POLICY",
    "SOURCE_SNAPSHOT",
    "ACCOUNT",
    "OUTBOX_EVENT",
    "REVERSAL_TARGET",
  ] as const)(
    "rejects a stale %s proof before any journal/outbox write",
    async (staleProofKind) => {
      const envelope = makeEnvelope("guard-proof-stale-" + staleProofKind.toLowerCase(), "1500");
      if (staleProofKind === "REVERSAL_TARGET") {
        envelope.posting.reversalOfJournalId = "journal-original";
      }
      const result = await postPostingEnvelopeV2(envelope, {
        guards: makeDatabaseGuards(staleProofKind),
        adapter: makeDatabaseAdapter(),
      });

      expect(result).toEqual({ ok: false, code: "GUARD_PROOF_STALE" });
      expect(await counts(prisma, envelope.posting.postingKey)).toEqual({
        headers: 0,
        lines: 0,
        outbox: 0,
      });
    },
  );

  it("commits balanced journal lines and pending outbox events in one transaction", async () => {
    const envelope = makeEnvelope("commit");
    expect(await postEnvelope(prisma, envelope)).toBe(true);
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({ headers: 1, lines: 2, outbox: 2 });
    const status = await prisma.$queryRawUnsafe<Array<{ status: string; debitTotal: bigint; creditTotal: bigint }>>(
      'SELECT "status","debitTotal","creditTotal" FROM "PostingV2TestHeader" WHERE "postingKey"=$1',
      envelope.posting.postingKey,
    );
    expect(status[0].status).toBe("POSTED");
    expect(status[0].debitTotal).toBe(maxSafe);
    expect(status[0].creditTotal).toBe(maxSafe);
    const delivery = await prisma.$queryRawUnsafe<Array<{ deliveryStatus: string }>>(
      'SELECT "deliveryStatus" FROM "PostingV2TestOutbox" WHERE "journalId"=(SELECT "id" FROM "PostingV2TestHeader" WHERE "postingKey"=$1)',
      envelope.posting.postingKey,
    );
    expect(delivery.map(row => row.deliveryStatus)).toEqual(["PENDING", "PENDING"]);
  });

  it("makes exact replay a no-op and rejects changed payload under the same posting key", async () => {
    const envelope = makeEnvelope("idempotency", "1200");
    expect(await postEnvelope(prisma, envelope)).toBe(true);
    expect(await postEnvelope(prisma, structuredClone(envelope))).toBe(false);
    const changed = structuredClone(envelope);
    changed.outbox[0].payload = { amountIrr: "1201", journalRef: "changed" };
    await expect(postEnvelope(prisma, changed)).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({ headers: 1, lines: 2, outbox: 2 });
  });

  it("rejects a self-reversal against the adapter-generated journal identity before writes", async () => {
    const envelope = makeEnvelope("self-reversal", "950");
    envelope.posting.reversalOfJournalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);

    const result = await postPostingEnvelopeV2(envelope, {
      guards: makeDatabaseGuards(),
      adapter: makeDatabaseAdapter(),
    });

    expect(result).toEqual({ ok: false, code: "JOURNAL_ID_CONFLICT" });
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({
      headers: 0,
      lines: 0,
      outbox: 0,
    });
  });

  it.each(["line", "outbox"] as const)(
    "rejects replay when persisted %s content no longer matches the canonical envelope",
    async (kind) => {
      const envelope = makeEnvelope("replay-corrupt-" + kind, "1050");
      expect(await postEnvelope(prisma, envelope)).toBe(true);
      const journalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);
      if (kind === "line") {
        await prisma.$executeRawUnsafe(
          'UPDATE "PostingV2TestLine" SET "accountCode"=$2 WHERE "journalId"=$1 AND "ordinal"=0',
          journalId,
          "CORRUPTED_ACCOUNT",
        );
      } else {
        await prisma.$executeRawUnsafe(
          'UPDATE "PostingV2TestOutbox" SET "payloadJson"=$2 WHERE "journalId"=$1 AND "eventOrdinal"=0',
          journalId,
          '{"tampered":true}',
        );
      }

      await expect(postEnvelope(prisma, structuredClone(envelope)))
        .rejects.toThrow("PERSISTED_INVARIANT_VIOLATION");
    },
  );

  it("fails closed when the same posting key already has an incomplete DRAFT", async () => {
    const envelope = makeEnvelope("incomplete", "850");
    const canonicalized = canonicalizePostingEnvelopeV2(envelope);
    if (!canonicalized.ok) throw new Error(canonicalized.code);
    const journalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);
    await prisma.$executeRawUnsafe(
      'INSERT INTO "PostingV2TestHeader" ("id","postingKey","sourceEventKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES ($1,$2,$3,$4,$5,\'DRAFT\',$6,$7)',
      journalId, envelope.posting.postingKey, envelope.posting.sourceEventKey,
      canonicalized.canonical, "seeded-incomplete", BigInt(850), BigInt(850),
    );
    await expect(postEnvelope(prisma, envelope)).rejects.toThrow("INCOMPLETE_EXISTING");
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({ headers: 1, lines: 0, outbox: 0 });
  });

  it.each([1, 2, 3, 4, 5, 6])("rolls back header, journal, and outbox writes after boundary %i", async (boundary) => {
    const envelope = makeEnvelope("rollback-" + boundary, "800");
    await expect(postEnvelope(prisma, envelope, boundary)).rejects.toThrow("INJECTED_AFTER_WRITE_" + boundary);
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({ headers: 0, lines: 0, outbox: 0 });
  });

  it("returns one committed winner for twelve concurrent duplicate requests", async () => {
    const envelope = makeEnvelope("concurrent", "4294967296");
    const results = await Promise.all(Array.from({ length: 12 }, () => postEnvelope(prisma, envelope)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await counts(prisma, envelope.posting.postingKey)).toEqual({ headers: 1, lines: 2, outbox: 2 });
  });
});
