import type { D1Database } from "@cloudflare/workers-types";
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { getD1Binding } from "@/lib/idempotency";
import type { PostingEnvelopeV2 } from "@/lib/finance/posting-envelope-v2";
import type {
  PostingEnvelopeV2Adapter,
  PostingAdapterResult,
  PostingGuardProof,
} from "@/lib/finance/posting-envelope-v2-service";

type PersistedLine = {
  lineNumber: number;
  accountCode: string;
  side: string;
  amountIrr: bigint | number;
  sourceRecordType: string;
  sourceRecordId: string;
};
type PersistedOutbox = {
  eventOrdinal: number;
  eventKey: string;
  eventType: string;
  eventSchemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  payloadCanonical: string;
  payloadDigest: string;
};
type PersistedJournal = {
  id: string;
  postingKey: string;
  sourceEventKey: string;
  canonicalSchemaVersion: number;
  fingerprintAlgorithm: string;
  postingFingerprint: string;
  canonicalIdentity: string;
  status: string;
  lines: PersistedLine[];
  outbox: PersistedOutbox[];
};

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function amount(value: string): bigint {
  const parsed = BigInt(value);
  if (parsed <= BigInt(0) || parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TypeError("Posting amount is outside the verified IRR safe-integer range");
  }
  return parsed;
}

function expectedLines(envelope: PostingEnvelopeV2) {
  return envelope.journal.lines.map((line) => ({
    lineNumber: line.lineNumber,
    accountCode: line.accountCode,
    side: line.side,
    amountIrr: amount(line.amountIrr),
    sourceRecordType: line.sourceRecordType,
    sourceRecordId: line.sourceRecordId,
  }));
}

async function expectedOutbox(envelope: PostingEnvelopeV2) {
  return Promise.all(envelope.outbox.map(async (event, eventOrdinal) => {
    const payloadCanonical = JSON.stringify(event.payload);
    return {
      eventOrdinal,
      eventKey: event.eventKey,
      eventType: event.eventType,
      eventSchemaVersion: event.eventSchemaVersion,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payloadCanonical,
      payloadDigest: await sha256(payloadCanonical),
    };
  }));
}

function sameLines(actual: PersistedLine[], expected: ReturnType<typeof expectedLines>): boolean {
  const ordered = [...actual].sort((a, b) => a.lineNumber - b.lineNumber);
  return ordered.length === expected.length && ordered.every((line, i) =>
    line.lineNumber === expected[i].lineNumber &&
    line.accountCode === expected[i].accountCode &&
    line.side === expected[i].side &&
    BigInt(line.amountIrr) === expected[i].amountIrr &&
    line.sourceRecordType === expected[i].sourceRecordType &&
    line.sourceRecordId === expected[i].sourceRecordId
  );
}

function sameOutbox(actual: PersistedOutbox[], expected: Awaited<ReturnType<typeof expectedOutbox>>): boolean {
  const ordered = [...actual].sort((a, b) => a.eventOrdinal - b.eventOrdinal);
  return ordered.length === expected.length && ordered.every((event, i) =>
    event.eventOrdinal === expected[i].eventOrdinal &&
    event.eventKey === expected[i].eventKey &&
    event.eventType === expected[i].eventType &&
    event.eventSchemaVersion === expected[i].eventSchemaVersion &&
    event.aggregateType === expected[i].aggregateType &&
    event.aggregateId === expected[i].aggregateId &&
    event.payloadCanonical === expected[i].payloadCanonical &&
    event.payloadDigest === expected[i].payloadDigest
  );
}

async function compareExisting(
  existing: PersistedJournal,
  envelope: PostingEnvelopeV2,
  canonicalIdentity: string,
  fingerprint: string,
): Promise<PostingAdapterResult> {
  if (existing.sourceEventKey !== envelope.posting.sourceEventKey) {
    return { status: "REJECTED", code: "SOURCE_EVENT_CONFLICT" };
  }
  if (existing.canonicalIdentity !== canonicalIdentity ||
      existing.canonicalSchemaVersion !== 2 ||
      existing.fingerprintAlgorithm !== "SHA-256" ||
      existing.postingFingerprint !== fingerprint) {
    return { status: "IDEMPOTENCY_CONFLICT" };
  }
  if (existing.status !== "POSTED") return { status: "INCOMPLETE_EXISTING" };
  const lines = expectedLines(envelope);
  const outbox = await expectedOutbox(envelope);
  if (!sameLines(existing.lines, lines) || !sameOutbox(existing.outbox, outbox)) {
    return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" };
  }
  return { status: "REPLAYED", journalId: existing.id };
}

async function verifyPrismaProofs(
  tx: Prisma.TransactionClient,
  proofs: PostingGuardProof[],
): Promise<boolean> {
  if (proofs.length === 0) return false;
  const rows = await tx.$queryRaw<Array<{ kind: string; subjectKey: string; revision: string }>>(
    Prisma.sql`SELECT "kind", "subjectKey", "revision"
      FROM "FinancialPostingGuardRevision"
      WHERE "status" = 'ACTIVE' AND (${Prisma.join(proofs.map((proof) =>
        Prisma.sql`("kind" = ${proof.kind} AND "subjectKey" = ${proof.subjectKey} AND "revision" = ${proof.revision})`
      ), " OR ")})
      FOR SHARE`
  );
  return rows.length === proofs.length && proofs.every((proof) =>
    rows.some((row) => row.kind === proof.kind && row.subjectKey === proof.subjectKey && row.revision === proof.revision)
  );
}

function prismaErrorCode(error: unknown): string {
  return error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "";
}

export function createPrismaPostingEnvelopeV2Adapter(db: PrismaClient): PostingEnvelopeV2Adapter {
  return {
    async post(input): Promise<PostingAdapterResult> {
      if (!(process.env.DATABASE_URL ?? "").startsWith("postgres")) {
        return { status: "REJECTED", code: "UNSUPPORTED_STORAGE_CAPABILITY" };
      }
      const fingerprint = await sha256(input.canonicalIdentity);
      const lines = expectedLines(input.envelope);
      const outbox = await expectedOutbox(input.envelope);
      const journalId = crypto.randomUUID();
      const postingAttemptToken = crypto.randomUUID();

      try {
        return await db.$transaction(async (tx) => {
          const proofValid = await verifyPrismaProofs(tx, input.guardProofs);
          if (!proofValid) return { status: "REJECTED", code: "GUARD_PROOF_STALE" } as const;

          const existingByKey = await tx.ledgerJournal.findUnique({
            where: { postingKey: input.postingKey },
            include: { lines: true, outbox: true },
          });
          if (existingByKey) {
            return compareExisting(existingByKey as PersistedJournal, input.envelope, input.canonicalIdentity, fingerprint);
          }
          const existingBySource = await tx.ledgerJournal.findUnique({
            where: { sourceEventKey: input.sourceEventKey },
            include: { lines: true, outbox: true },
          });
          if (existingBySource) return { status: "REJECTED", code: "SOURCE_EVENT_CONFLICT" } as const;

          const accountCodes = [...new Set(lines.map((line) => line.accountCode))];
          const accounts = await tx.$queryRaw<Array<{ code: string }>>(
            Prisma.sql`SELECT "code" FROM "LedgerAccount"
              WHERE "status" = 'ACTIVE' AND "code" IN (${Prisma.join(accountCodes)})
              FOR SHARE`
          );
          if (accounts.length !== accountCodes.length) {
            return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" } as const;
          }

          if (input.envelope.posting.reversalOfJournalId) {
            if (input.envelope.posting.reversalOfJournalId === journalId) {
              return { status: "REJECTED", code: "JOURNAL_ID_CONFLICT" } as const;
            }
            const target = await tx.ledgerJournal.findUnique({
              where: { id: input.envelope.posting.reversalOfJournalId },
              select: { id: true, status: true, reversedBy: { select: { id: true } } },
            });
            if (!target || target.status !== "POSTED" || target.reversedBy) {
              return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" } as const;
            }
          }

          const posting = input.envelope.posting;
          await tx.ledgerJournal.create({
            data: {
              id: journalId,
              postingKey: input.postingKey,
              sourceEventKey: input.sourceEventKey,
              eventType: posting.eventType,
              sourceType: posting.source.type,
              sourceId: posting.source.id,
              sourceVersionOrSnapshotId: posting.source.versionOrSnapshotId,
              currency: "IRR",
              financialUnitStatus: "VERIFIED_IRR",
              policyId: posting.policy?.policyId ?? null,
              policyVersionId: posting.policy?.policyVersionId ?? null,
              policyContentDigest: posting.policy?.policyContentDigest ?? null,
              reversalOfJournalId: posting.reversalOfJournalId,
              canonicalSchemaVersion: 2,
              fingerprintAlgorithm: "SHA-256",
              postingFingerprint: fingerprint,
              canonicalIdentity: input.canonicalIdentity,
              postingAttemptToken,
              status: "DRAFT",
              debitTotalIrr: BigInt(input.envelope.journal.lines
                .filter((line) => line.side === "DEBIT")
                .reduce((sum, line) => sum + BigInt(line.amountIrr), BigInt(0))),
              creditTotalIrr: BigInt(input.envelope.journal.lines
                .filter((line) => line.side === "CREDIT")
                .reduce((sum, line) => sum + BigInt(line.amountIrr), BigInt(0))),
              lineCount: lines.length,
              outboxCount: outbox.length,
            },
          });

          for (const line of lines) {
            await tx.ledgerJournalLine.create({ data: { id: crypto.randomUUID(), journalId, ...line } });
          }
          for (const event of outbox) {
            await tx.ledgerOutboxEvent.create({
              data: {
                id: crypto.randomUUID(),
                journalId,
                ...event,
                state: "PENDING",
                attemptCount: 0,
              },
            });
          }

          const persisted = await tx.ledgerJournal.findUniqueOrThrow({
            where: { id: journalId },
            include: { lines: true, outbox: true },
          }) as PersistedJournal;
          if (!sameLines(persisted.lines, lines) || !sameOutbox(persisted.outbox, outbox)) {
            throw new Error("PERSISTED_INVARIANT_VIOLATION");
          }

          await tx.ledgerJournal.update({
            where: { id: journalId },
            data: { status: "POSTED", postedAt: new Date() },
          });
          return { status: "POSTED", journalId } as const;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        const code = prismaErrorCode(error);
        if (code === "P2034") return { status: "RETRYABLE_FAILURE" };
        if (code === "P2002") {
          const existing = await db.ledgerJournal.findUnique({
            where: { postingKey: input.postingKey },
            include: { lines: true, outbox: true },
          });
          if (existing) return compareExisting(existing as PersistedJournal, input.envelope, input.canonicalIdentity, fingerprint);
          const source = await db.ledgerJournal.findUnique({ where: { sourceEventKey: input.sourceEventKey } });
          if (source) return { status: "REJECTED", code: "SOURCE_EVENT_CONFLICT" };
          return { status: "RETRYABLE_FAILURE" };
        }
        throw error;
      }
    },
  };
}

type D1Row = Record<string, unknown>;
type D1Prepared = ReturnType<D1Database["prepare"]>;

async function readD1Journal(db: D1Database, postingKey: string): Promise<PersistedJournal | null> {
  const header = await db.prepare('SELECT * FROM "LedgerJournal" WHERE "postingKey" = ?')
    .bind(postingKey).first<D1Row>();
  if (!header) return null;
  const [lineRows, outboxRows] = await Promise.all([
    db.prepare('SELECT * FROM "LedgerJournalLine" WHERE "journalId" = ? ORDER BY "lineNumber" ASC')
      .bind(String(header.id)).all<D1Row>(),
    db.prepare('SELECT * FROM "LedgerOutboxEvent" WHERE "journalId" = ? ORDER BY "eventOrdinal" ASC')
      .bind(String(header.id)).all<D1Row>(),
  ]);
  return {
    id: String(header.id),
    postingKey: String(header.postingKey),
    sourceEventKey: String(header.sourceEventKey),
    canonicalSchemaVersion: Number(header.canonicalSchemaVersion),
    fingerprintAlgorithm: String(header.fingerprintAlgorithm),
    postingFingerprint: String(header.postingFingerprint),
    canonicalIdentity: String(header.canonicalIdentity),
    status: String(header.status),
    lines: (lineRows.results ?? []) as unknown as PersistedLine[],
    outbox: (outboxRows.results ?? []) as unknown as PersistedOutbox[],
  };
}

async function readD1SourceConflict(db: D1Database, sourceEventKey: string): Promise<boolean> {
  const row = await db.prepare('SELECT "id" FROM "LedgerJournal" WHERE "sourceEventKey" = ?')
    .bind(sourceEventKey).first();
  return Boolean(row);
}

function d1ErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createD1PostingEnvelopeV2Adapter(db: D1Database): PostingEnvelopeV2Adapter {
  return {
    async post(input): Promise<PostingAdapterResult> {
      const fingerprint = await sha256(input.canonicalIdentity);
      const lines = expectedLines(input.envelope);
      const outbox = await expectedOutbox(input.envelope);
      const journalId = crypto.randomUUID();
      const postingAttemptToken = crypto.randomUUID();
      const now = new Date().toISOString();
      const proofClauses = input.guardProofs.map(() => '("kind" = ? AND "subjectKey" = ? AND "revision" = ? AND "status" = \'ACTIVE\')').join(" OR ");
      const proofValues = input.guardProofs.flatMap((proof) => [proof.kind, proof.subjectKey, proof.revision]);
      const codes = [...new Set(lines.map((line) => line.accountCode))];
      const accountPlaceholders = codes.map(() => "?").join(",");
      const guardSql = proofClauses || "0";
      const header = db.prepare(
        'INSERT INTO "LedgerJournal" ("id","postingKey","sourceEventKey","eventType","sourceType","sourceId","sourceVersionOrSnapshotId","currency","financialUnitStatus","policyId","policyVersionId","policyContentDigest","reversalOfJournalId","canonicalSchemaVersion","fingerprintAlgorithm","postingFingerprint","canonicalIdentity","postingAttemptToken","status","debitTotalIrr","creditTotalIrr","lineCount","outboxCount","createdAt") ' +
        'SELECT CASE WHEN (SELECT COUNT(*) FROM "FinancialPostingGuardRevision" WHERE ' + guardSql + ') = ? ' +
        'AND (SELECT COUNT(*) FROM "LedgerAccount" WHERE "status" = \'ACTIVE\' AND "code" IN (' + accountPlaceholders + ')) = ? ' +
        'THEN ? ELSE NULL END,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?'
      ).bind(
        ...proofValues, input.guardProofs.length, ...codes, codes.length,
        journalId, input.postingKey, input.sourceEventKey, input.envelope.posting.eventType,
        input.envelope.posting.source.type, input.envelope.posting.source.id,
        input.envelope.posting.source.versionOrSnapshotId, "IRR", "VERIFIED_IRR",
        input.envelope.posting.policy?.policyId ?? null,
        input.envelope.posting.policy?.policyVersionId ?? null,
        input.envelope.posting.policy?.policyContentDigest ?? null,
        input.envelope.posting.reversalOfJournalId, 2, "SHA-256", fingerprint,
        input.canonicalIdentity, postingAttemptToken, "DRAFT",
        Number(lines.filter((line) => line.side === "DEBIT").reduce((sum, line) => sum + line.amountIrr, BigInt(0))),
        Number(lines.filter((line) => line.side === "CREDIT").reduce((sum, line) => sum + line.amountIrr, BigInt(0))),
        lines.length, outbox.length, now,
      );

      const statements: D1Prepared[] = [header];
      for (const line of lines) {
        statements.push(db.prepare(
          'INSERT INTO "LedgerJournalLine" ("id","journalId","lineNumber","accountCode","side","amountIrr","sourceRecordType","sourceRecordId","createdAt") ' +
          'SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "LedgerJournal" WHERE "id" = ? AND "status" = \'DRAFT\')'
        ).bind(
          crypto.randomUUID(), journalId, line.lineNumber, line.accountCode, line.side,
          Number(line.amountIrr), line.sourceRecordType, line.sourceRecordId, now, journalId,
        ));
      }
      for (const event of outbox) {
        statements.push(db.prepare(
          'INSERT INTO "LedgerOutboxEvent" ("id","eventKey","journalId","eventOrdinal","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadCanonical","payloadDigest","state","attemptCount","nextAttemptAt","createdAt","updatedAt") ' +
          'SELECT ?,?,?,?,?,?,?,?,?,?,\'PENDING\',0,?,?,? WHERE EXISTS (SELECT 1 FROM "LedgerJournal" WHERE "id" = ? AND "status" = \'DRAFT\')'
        ).bind(
          crypto.randomUUID(), event.eventKey, journalId, event.eventOrdinal, event.eventType,
          event.eventSchemaVersion, event.aggregateType, event.aggregateId,
          event.payloadCanonical, event.payloadDigest, now, now, now, journalId,
        ));
      }
      statements.push(db.prepare(
        'UPDATE "LedgerJournal" SET "status" = \'POSTED\', "postedAt" = ? WHERE "id" = ? AND "postingAttemptToken" = ? AND "status" = \'DRAFT\''
      ).bind(now, journalId, postingAttemptToken));

      try {
        const results = await db.batch(statements);
        const headerChanges = Number(results[0]?.meta?.changes ?? 0);
        const finalChanges = Number(results[results.length - 1]?.meta?.changes ?? 0);
        if (headerChanges !== 1 || finalChanges !== 1) return { status: "RETRYABLE_FAILURE" };
        const persisted = await readD1Journal(db, input.postingKey);
        if (!persisted) return { status: "RETRYABLE_FAILURE" };
        const comparison = await compareExisting(persisted, input.envelope, input.canonicalIdentity, fingerprint);
        return comparison.status === "REPLAYED"
          ? { status: "POSTED", journalId: persisted.id }
          : comparison.status === "INCOMPLETE_EXISTING"
            ? { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" }
            : comparison;
      } catch (error) {
        const existing = await readD1Journal(db, input.postingKey);
        if (existing) return compareExisting(existing, input.envelope, input.canonicalIdentity, fingerprint);
        if (await readD1SourceConflict(db, input.sourceEventKey)) {
          return { status: "REJECTED", code: "SOURCE_EVENT_CONFLICT" };
        }
        const proofCount = await db.prepare(
          'SELECT COUNT(*) AS count FROM "FinancialPostingGuardRevision" WHERE ' + guardSql
        ).bind(...proofValues).first<{ count: number }>();
        if (Number(proofCount?.count ?? 0) !== input.guardProofs.length) {
          return { status: "REJECTED", code: "GUARD_PROOF_STALE" };
        }
        const accountCount = await db.prepare(
          'SELECT COUNT(*) AS count FROM "LedgerAccount" WHERE "status" = \'ACTIVE\' AND "code" IN (' + accountPlaceholders + ')'
        ).bind(...codes).first<{ count: number }>();
        if (Number(accountCount?.count ?? 0) !== codes.length) {
          return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" };
        }
        const message = d1ErrorText(error);
        if (/locked|busy|timeout|temporar/i.test(message)) return { status: "RETRYABLE_FAILURE" };
        if (/LEDGER_REVERSAL_TARGET_NOT_POSTED|FOREIGN KEY constraint failed/i.test(message)) {
          return { status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" };
        }
        throw error;
      }
    },
  };
}

export async function createProductionPostingEnvelopeV2Adapter(
  db: PrismaClient,
): Promise<PostingEnvelopeV2Adapter> {
  const d1 = await getD1Binding();
  return d1 ? createD1PostingEnvelopeV2Adapter(d1) : createPrismaPostingEnvelopeV2Adapter(db);
}
