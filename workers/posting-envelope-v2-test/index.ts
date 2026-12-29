// Test-only Worker for Posting Envelope V2 journal + outbox atomicity.
// Uses Wrangler/workerd's local D1 binding and test-owned tables only.
// Never imported by the application and never deployed.
import {
  canonicalizePostingEnvelopeV2,
  derivePostingKeyV2,
  type PostingEnvelopeV2,
} from "../../src/lib/finance/posting-envelope-v2";
import {
  postPostingEnvelopeV2,
  type PostingEnvelopeV2Guards,
  type PostingGuardProof,
} from "../../src/lib/finance/posting-envelope-v2-service";
import { createD1PostingEnvelopeV2Adapter } from "../../src/lib/finance/posting-envelope-v2-persistence-d1";
import type { D1Database } from "@cloudflare/workers-types";

type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
};
type D1Binding = {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<Array<{ meta: { changes: number } }>>;
};
type Env = { DB: D1Binding };
type RequestBody = { envelope?: unknown; failAfter?: number };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const stmt = (env: Env, sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql).bind(...values);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return json({ ok: row?.ok === 1 });
    }

    if (url.pathname === "/production-post" && request.method === "POST") {
      let body: { envelope?: unknown; suspendSourceProof?: boolean };
      try {
        body = await request.json() as { envelope?: unknown; suspendSourceProof?: boolean };
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      const canonicalized = canonicalizePostingEnvelopeV2(body.envelope);
      if (!canonicalized.ok) return json({ error: canonicalized.code, path: canonicalized.path }, 400);
      const envelope = JSON.parse(canonicalized.canonical) as PostingEnvelopeV2;
      if (envelope.posting.postingKey !== derivePostingKeyV2(envelope.posting.sourceEventKey)) {
        return json({ error: "INVALID_POSTING_KEY" }, 400);
      }

      const posting = envelope.posting;
      const proofs: PostingGuardProof[] = [
        { kind: "EVENT_TYPE", subjectKey: posting.eventType + ":" + posting.source.type, revision: "r1" },
        {
          kind: "POLICY",
          subjectKey: posting.policy
            ? posting.policy.policyId + ":" + posting.policy.policyVersionId + ":" + posting.policy.policyContentDigest
            : posting.eventType + ":policy-neutral",
          revision: "r1",
        },
        {
          kind: "SOURCE_SNAPSHOT",
          subjectKey: posting.source.type + ":" + posting.source.id + ":" +
            posting.source.versionOrSnapshotId + ":" + posting.sourceEventKey,
          revision: "r1",
        },
        ...envelope.journal.lines.map((line) => ({
          kind: "ACCOUNT" as const,
          subjectKey: line.accountCode,
          revision: "r1",
        })),
        ...envelope.outbox.map((event) => ({
          kind: "OUTBOX_EVENT" as const,
          subjectKey: event.eventType + ":v" + event.eventSchemaVersion,
          revision: "r1",
        })),
      ];
      if (posting.reversalOfJournalId) {
        proofs.push({ kind: "REVERSAL_TARGET", subjectKey: posting.reversalOfJournalId, revision: "r1" });
      }

      const now = new Date().toISOString();
      const accountCodes = [...new Set(envelope.journal.lines.map((line) => line.accountCode))];
      for (const code of accountCodes) {
        const normalSide = envelope.journal.lines.find((line) => line.accountCode === code)?.side ?? "DEBIT";
        await env.DB.prepare(
          'INSERT INTO "LedgerAccount" ("id","code","name","normalSide","status","createdAt","updatedAt") VALUES (?,?,?,?,\'ACTIVE\',?,?) ON CONFLICT("code") DO NOTHING'
        ).bind(crypto.randomUUID(), code, "Test-only account " + code, normalSide, now, now).run();
      }
      for (const proof of proofs) {
        await env.DB.prepare(
          'INSERT INTO "FinancialPostingGuardRevision" ("id","kind","subjectKey","revision","status","updatedAt") VALUES (?,?,?,? ,\'ACTIVE\',?) ON CONFLICT("kind","subjectKey") DO UPDATE SET "revision"=excluded."revision","status"=excluded."status","updatedAt"=excluded."updatedAt"'
        ).bind(crypto.randomUUID(), proof.kind, proof.subjectKey, proof.revision, now).run();
      }
      if (body.suspendSourceProof) {
        const sourceProof = proofs.find((proof) => proof.kind === "SOURCE_SNAPSHOT");
        if (sourceProof) {
          await env.DB.prepare(
            'UPDATE "FinancialPostingGuardRevision" SET "status"=\'SUSPENDED\',"revision"=\'r2\',"updatedAt"=? WHERE "kind"=\'SOURCE_SNAPSHOT\' AND "subjectKey"=?'
          ).bind(now, sourceProof.subjectKey).run();
        }
      }

      const guards: PostingEnvelopeV2Guards = {
        validateEventType: async () => ({ ok: true, proof: proofs[0] }),
        validatePolicy: async () => ({ ok: true, proof: proofs[1] }),
        verifySourceSnapshot: async () => ({ ok: true, proof: proofs[2] }),
        validateAccountCode: async ({ line }) => ({
          ok: true,
          proof: proofs.find((proof) => proof.kind === "ACCOUNT" &&
            proof.subjectKey === line.accountCode)!,
        }),
        validateOutboxEvent: async ({ event }) => ({
          ok: true,
          proof: proofs.find((proof) => proof.kind === "OUTBOX_EVENT" && proof.subjectKey === event.eventType + ":v" + event.eventSchemaVersion)!,
        }),
        validateReversalTarget: async ({ reversalOfJournalId }) => ({
          ok: true,
          proof: proofs.find((proof) => proof.kind === "REVERSAL_TARGET" && proof.subjectKey === reversalOfJournalId)!,
        }),
      };
      const result = await postPostingEnvelopeV2(envelope, {
        guards,
        adapter: createD1PostingEnvelopeV2Adapter(env.DB as unknown as D1Database),
      });
      const status = result.ok ? 200 :
        result.code === "IDEMPOTENCY_CONFLICT" || result.code === "INCOMPLETE_EXISTING" ? 409 :
        result.code === "STORAGE_RETRYABLE" ? 503 : 422;
      return json(result, status);
    }

    if (url.pathname === "/production-inspect" && request.method === "GET") {
      const postingKey = url.searchParams.get("postingKey");
      if (!postingKey) return json({ error: "MISSING_POSTING_KEY" }, 400);
      const header = await env.DB.prepare(
        'SELECT "id","postingKey","sourceEventKey","status","debitTotalIrr","creditTotalIrr" FROM "LedgerJournal" WHERE "postingKey"=?'
      ).bind(postingKey).first();
      const lines = await env.DB.prepare(
        'SELECT "lineNumber","accountCode","side","amountIrr","sourceRecordType","sourceRecordId" FROM "LedgerJournalLine" WHERE "journalId"=(SELECT "id" FROM "LedgerJournal" WHERE "postingKey"=?) ORDER BY "lineNumber"'
      ).bind(postingKey).all();
      const outbox = await env.DB.prepare(
        'SELECT "eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadCanonical","state" FROM "LedgerOutboxEvent" WHERE "journalId"=(SELECT "id" FROM "LedgerJournal" WHERE "postingKey"=?) ORDER BY "eventOrdinal"'
      ).bind(postingKey).all();
      return json({ header, lines: lines.results, outbox: outbox.results });
    }

    if (url.pathname === "/production-fail" && request.method === "POST") {
      let body: { eventKey?: unknown };
      try {
        body = await request.json() as { eventKey?: unknown };
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      if (typeof body.eventKey !== "string" || !body.eventKey.trim()) {
        return json({ error: "INVALID_EVENT_KEY" }, 400);
      }
      await env.DB.prepare(
        'INSERT INTO "PostingProductionFailureProbe" ("eventKey") VALUES (?)'
      ).bind(body.eventKey).run();
      return json({ ok: true });
    }

    if (url.pathname === "/post" && request.method === "POST") {
      let body: RequestBody;
      try {
        body = await request.json() as RequestBody;
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      if (
        body.failAfter !== undefined &&
        (!Number.isSafeInteger(body.failAfter) || (body.failAfter as number) < 1)
      ) {
        return json({ error: "INVALID_FAILURE_POINT" }, 400);
      }

      const canonicalized = canonicalizePostingEnvelopeV2(body.envelope);
      if (!canonicalized.ok) return json({ error: canonicalized.code, path: canonicalized.path }, 400);
      const envelope = JSON.parse(canonicalized.canonical) as PostingEnvelopeV2;
      if (envelope.posting.postingKey !== derivePostingKeyV2(envelope.posting.sourceEventKey)) {
        return json({ error: "INVALID_POSTING_KEY" }, 400);
      }
      const fingerprint = canonicalized.canonical;
      const journalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);
      if (envelope.posting.reversalOfJournalId === journalId) {
        return json({ error: "JOURNAL_ID_CONFLICT" }, 409);
      }
      const postingToken = crypto.randomUUID();
      const lines = envelope.journal.lines;
      const events = envelope.outbox;

      const statements: D1Statement[] = [];

      // Header totals are stored as decimal text in this probe so the test
      // does not depend on JS number coercion at the D1 boundary.
      const totals = lines.reduce((acc, line) => {
        const amount = BigInt(line.amountIrr);
        if (line.side === "DEBIT") acc.debit += amount;
        else acc.credit += amount;
        return acc;
      }, { debit: BigInt(0), credit: BigInt(0) });
      statements.push(stmt(env,
        'INSERT INTO "PostingTestHeader" ("id","postingKey","sourceEventKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES (?,?,?,?,?,\'DRAFT\',?,?) ON CONFLICT DO NOTHING',
        journalId, envelope.posting.postingKey, envelope.posting.sourceEventKey,
        fingerprint, postingToken, totals.debit.toString(), totals.credit.toString()));

      for (const [ordinal, line] of lines.entries()) {
        statements.push(stmt(env,
          'INSERT INTO "PostingTestLine" ("id","journalId","ordinal","accountCode","side","amountIrr","sourceRecordType","sourceRecordId") SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "PostingTestHeader" WHERE "id"=? AND "fingerprint"=? AND "postingToken"=? AND "status"=\'DRAFT\')',
          journalId + ":line:" + ordinal, journalId, ordinal, line.accountCode,
          line.side, line.amountIrr, line.sourceRecordType, line.sourceRecordId,
          journalId, fingerprint, postingToken));
      }

      // Verify exact line count and totals, then mark the header POSTED.
      // Outbox rows are inserted after this transition but before the same
      // D1 batch commits, so a failed event insert rolls back the POSTED state.
      statements.push(stmt(env,
        'UPDATE "PostingTestHeader" SET "status"=\'POSTED\' WHERE "id"=? AND "fingerprint"=? AND "postingToken"=? AND "status"=\'DRAFT\' AND (SELECT COUNT(*) FROM "PostingTestLine" WHERE "journalId"=?)=? AND (SELECT COALESCE(SUM(CASE WHEN "side"=\'DEBIT\' THEN CAST("amountIrr" AS INTEGER) ELSE 0 END),0) FROM "PostingTestLine" WHERE "journalId"=?)=? AND (SELECT COALESCE(SUM(CASE WHEN "side"=\'CREDIT\' THEN CAST("amountIrr" AS INTEGER) ELSE 0 END),0) FROM "PostingTestLine" WHERE "journalId"=?)=?',
        journalId, fingerprint, postingToken, journalId, lines.length,
        journalId, Number(totals.debit), journalId, Number(totals.credit)));

      for (const [ordinal, event] of events.entries()) {
        statements.push(stmt(env,
          'INSERT INTO "PostingTestOutbox" ("id","journalId","eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadJson","deliveryStatus") SELECT ?,?,?,?,?,?,?,?, ?,\'PENDING\' WHERE EXISTS (SELECT 1 FROM "PostingTestHeader" WHERE "id"=? AND "fingerprint"=? AND "postingToken"=? AND "status"=\'POSTED\')',
          journalId + ":outbox:" + ordinal, journalId, ordinal, event.eventKey,
          event.eventType, event.eventSchemaVersion, event.aggregateType,
          event.aggregateId, JSON.stringify(event.payload), journalId, fingerprint, postingToken));
      }

      const expectedWriteCount = statements.length;
      if (body.failAfter !== undefined) {
        if ((body.failAfter as number) > expectedWriteCount) {
          return json({ error: "INVALID_FAILURE_POINT", max: expectedWriteCount }, 400);
        }
        // FailureProbe contains a permanent sentinel row. Inserting that same
        // key fails at the selected boundary and must roll back the full D1 batch.
        statements.splice(body.failAfter as number, 0,
          stmt(env, 'INSERT INTO "PostingTestFailureProbe" ("id") VALUES (?)', "always-fails"));
      }

      let results: Array<{ meta: { changes: number } }>;
      try {
        results = await env.DB.batch(statements);
      } catch {
        return json({ error: "BATCH_ROLLED_BACK" }, 500);
      }

      const header = await env.DB.prepare(
        'SELECT "id","sourceEventKey","fingerprint","status","debitTotal","creditTotal" FROM "PostingTestHeader" WHERE "postingKey"=?'
      ).bind(envelope.posting.postingKey).first<{
        id: string; sourceEventKey: string; fingerprint: string; status: string; debitTotal: string; creditTotal: string;
      }>();

      if (!header || header.fingerprint !== fingerprint) {
        return json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
      }
      const created = results[0]?.meta.changes === 1;
      if (!created) {
        if (header.status !== "POSTED") return json({ error: "INCOMPLETE_EXISTING" }, 409);
      } else {
        const lineStart = 1;
        const postedIndex = lineStart + lines.length;
        const outboxStart = postedIndex + 1;
        if (
          header.status !== "POSTED" ||
          results.length !== expectedWriteCount ||
          results.slice(lineStart, postedIndex).some(result => result.meta.changes !== 1) ||
          results[postedIndex]?.meta.changes !== 1 ||
          results.slice(outboxStart).some(result => result.meta.changes !== 1)
        ) {
          return json({ error: "PERSISTED_ENVELOPE_INVARIANT_VIOLATION" }, 500);
        }
      }

      const persistedLines = await env.DB.prepare(
        'SELECT "ordinal","accountCode","side","amountIrr","sourceRecordType","sourceRecordId" FROM "PostingTestLine" WHERE "journalId"=? ORDER BY "ordinal"'
      ).bind(journalId).all<{
        ordinal: number; accountCode: string; side: string; amountIrr: string;
        sourceRecordType: string; sourceRecordId: string;
      }>();
      const persistedOutbox = await env.DB.prepare(
        'SELECT "eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadJson" FROM "PostingTestOutbox" WHERE "journalId"=? ORDER BY "eventOrdinal"'
      ).bind(journalId).all<{
        eventOrdinal: number; eventKey: string; eventType: string; eventSchemaVersion: number;
        aggregateType: string; aggregateId: string; payloadJson: string;
      }>();

      const linesMatch = persistedLines.results.length === lines.length &&
        persistedLines.results.every((row, index) => {
          const expected = lines[index];
          return row.ordinal === index &&
            row.accountCode === expected.accountCode &&
            row.side === expected.side &&
            BigInt(row.amountIrr).toString() === BigInt(expected.amountIrr).toString() &&
            row.sourceRecordType === expected.sourceRecordType &&
            row.sourceRecordId === expected.sourceRecordId;
        });
      const outboxMatches = persistedOutbox.results.length === events.length &&
        persistedOutbox.results.every((row, index) => {
          const expected = events[index];
          return row.eventOrdinal === index &&
            row.eventKey === expected.eventKey &&
            row.eventType === expected.eventType &&
            row.eventSchemaVersion === expected.eventSchemaVersion &&
            row.aggregateType === expected.aggregateType &&
            row.aggregateId === expected.aggregateId &&
            row.payloadJson === JSON.stringify(expected.payload);
        });

      if (
        header.id !== journalId ||
        header.sourceEventKey !== envelope.posting.sourceEventKey ||
        header.debitTotal !== totals.debit.toString() ||
        header.creditTotal !== totals.credit.toString() ||
        header.status !== "POSTED" ||
        !linesMatch ||
        !outboxMatches
      ) {
        return json({ error: "PERSISTED_ENVELOPE_INVARIANT_VIOLATION" }, 500);
      }

      return json({
        ok: true,
        created,
        status: header.status,
        lineCount: persistedLines.results.length,
        outboxCount: persistedOutbox.results.length,
        debitTotalIrr: totals.debit.toString(),
        creditTotalIrr: totals.credit.toString(),
      });
    }

    if (url.pathname === "/test-financial-posting-task-guards" && request.method === "POST") {
      const taskId = crypto.randomUUID();
      const sourceId = "invoice-task-guard-" + taskId;
      const sourceEventKey = "mekanix:invoice-issued:" + sourceId + ":v1";
      const now = new Date().toISOString();
      await env.DB.prepare(
        'INSERT INTO "FinancialPostingTask" ("id","sourceEventKey","sourceType","sourceId","eventType","billingCaseId","invoiceId","amountIrr","state","attemptCount","nextAttemptAt","createdAt","updatedAt") ' +
        'VALUES (?, ?, \'Invoice\', ?, \'INVOICE_ISSUED_GROSS\', ?, ?, 12345, \'PENDING\', 0, ?, ?, ?)'
      ).bind(taskId, sourceEventKey, sourceId, "billing-case-d1-task-guard", sourceId, now, now, now).run();

      let amountBoundEnforced = false;
      try {
        const overflowId = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO "FinancialPostingTask" ("id","sourceEventKey","sourceType","sourceId","eventType","billingCaseId","invoiceId","amountIrr","state","attemptCount","nextAttemptAt","createdAt","updatedAt") ' +
          'VALUES (?, ?, \'Invoice\', ?, \'INVOICE_ISSUED_GROSS\', ?, ?, 9007199254740992, \'PENDING\', 0, ?, ?, ?)'
        ).bind(
          overflowId,
          "mekanix:invoice-issued:invoice-task-overflow-" + overflowId + ":v1",
          "invoice-task-overflow-" + overflowId,
          "billing-case-d1-task-overflow",
          "invoice-task-overflow-" + overflowId,
          now,
          now,
          now,
        ).run();
      } catch {
        amountBoundEnforced = true;
      }

      let identityImmutable = false;
      try {
        await env.DB.prepare(
          'UPDATE "FinancialPostingTask" SET "amountIrr"=12346 WHERE "id"=?'
        ).bind(taskId).run();
      } catch {
        identityImmutable = true;
      }

      let deleteImmutable = false;
      try {
        await env.DB.prepare(
          'DELETE FROM "FinancialPostingTask" WHERE "id"=?'
        ).bind(taskId).run();
      } catch {
        deleteImmutable = true;
      }

      let leaseInvariantEnforced = false;
      try {
        await env.DB.prepare(
          'UPDATE "FinancialPostingTask" SET "state"=\'LEASED\' WHERE "id"=?'
        ).bind(taskId).run();
      } catch {
        leaseInvariantEnforced = true;
      }

      let postedJournalInvariantEnforced = false;
      try {
        await env.DB.prepare(
          'UPDATE "FinancialPostingTask" SET "state"=\'POSTED\' WHERE "id"=?'
        ).bind(taskId).run();
      } catch {
        postedJournalInvariantEnforced = true;
      }

      await env.DB.prepare(
        'UPDATE "FinancialPostingTask" SET "state"=\'LEASED\',"leaseToken"=?,"leaseUntil"=?,"updatedAt"=? WHERE "id"=?'
      ).bind("test-lease-" + taskId, new Date(Date.now() + 60_000).toISOString(), now, taskId).run();

      const persisted = await env.DB.prepare(
        'SELECT "sourceEventKey","amountIrr","state","leaseToken" FROM "FinancialPostingTask" WHERE "id"=?'
      ).bind(taskId).first<{
        sourceEventKey: string;
        amountIrr: number;
        state: string;
        leaseToken: string | null;
      }>();

      if (
        !amountBoundEnforced ||
        !identityImmutable ||
        !deleteImmutable ||
        !leaseInvariantEnforced ||
        !postedJournalInvariantEnforced ||
        !persisted ||
        persisted.sourceEventKey !== sourceEventKey ||
        Number(persisted.amountIrr) !== 12345 ||
        persisted.state !== "LEASED" ||
        !persisted.leaseToken
      ) {
        return json({ error: "FINANCIAL_POSTING_TASK_D1_GUARD_INVARIANT_FAILED" }, 500);
      }
      return json({ ok: true, amountBoundEnforced, identityImmutable, deleteImmutable, leaseInvariantEnforced, postedJournalInvariantEnforced, mutableLeaseAllowed: true, state: persisted.state });
    }

    if (url.pathname === "/seed-incomplete" && request.method === "POST") {
      let body: RequestBody;
      try {
        body = await request.json() as RequestBody;
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      const canonicalized = canonicalizePostingEnvelopeV2(body.envelope);
      if (!canonicalized.ok) return json({ error: canonicalized.code }, 400);
      const envelope = JSON.parse(canonicalized.canonical) as PostingEnvelopeV2;
      if (envelope.posting.postingKey !== derivePostingKeyV2(envelope.posting.sourceEventKey)) {
        return json({ error: "INVALID_POSTING_KEY" }, 400);
      }
      const totals = envelope.journal.lines.reduce((acc, line) => {
        const amount = BigInt(line.amountIrr);
        if (line.side === "DEBIT") acc.debit += amount;
        else acc.credit += amount;
        return acc;
      }, { debit: BigInt(0), credit: BigInt(0) });
      const journalId = "journal:" + encodeURIComponent(envelope.posting.postingKey);
      try {
        await env.DB.prepare(
          'INSERT INTO "PostingTestHeader" ("id","postingKey","sourceEventKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES (?,?,?,?,?,\'DRAFT\',?,?)'
        ).bind(journalId, envelope.posting.postingKey, envelope.posting.sourceEventKey,
          canonicalized.canonical, "seeded-incomplete", totals.debit.toString(), totals.credit.toString()).run();
        return json({ ok: true, seeded: true });
      } catch {
        return json({ error: "SEED_FAILED" }, 409);
      }
    }

    // Test-only fault injection endpoint; this worker is local-D1 test infrastructure only.
    if (url.pathname === "/tamper" && request.method === "POST") {
      let body: { postingKey?: unknown; target?: unknown };
      try {
        body = await request.json() as { postingKey?: unknown; target?: unknown };
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      if (
        typeof body.postingKey !== "string" ||
        (body.target !== "line" && body.target !== "outbox")
      ) {
        return json({ error: "INVALID_TAMPER_REQUEST" }, 400);
      }
      const header = await env.DB.prepare(
        'SELECT "id" FROM "PostingTestHeader" WHERE "postingKey"=?'
      ).bind(body.postingKey).first<{ id: string }>();
      if (!header) return json({ error: "POSTING_NOT_FOUND" }, 404);
      const result = body.target === "line"
        ? await env.DB.prepare(
            'UPDATE "PostingTestLine" SET "accountCode"=\'TAMPERED_ACCOUNT\' WHERE "journalId"=? AND "ordinal"=0'
          ).bind(header.id).run()
        : await env.DB.prepare(
            'UPDATE "PostingTestOutbox" SET "payloadJson"=\'{\"tampered\":true}\' WHERE "journalId"=? AND "eventOrdinal"=0'
          ).bind(header.id).run();
      if (result.meta.changes !== 1) return json({ error: "TAMPER_TARGET_NOT_FOUND" }, 409);
      return json({ ok: true, target: body.target });
    }

    if (url.pathname === "/inspect" && request.method === "GET") {
      const postingKey = url.searchParams.get("postingKey");
      if (!postingKey) return json({ error: "MISSING_POSTING_KEY" }, 400);
      const header = await env.DB.prepare(
        'SELECT "id","postingKey","sourceEventKey","fingerprint","status","debitTotal","creditTotal" FROM "PostingTestHeader" WHERE "postingKey"=?'
      ).bind(postingKey).first();
      const lines = await env.DB.prepare(
        'SELECT "ordinal","accountCode","side","amountIrr","sourceRecordType","sourceRecordId" FROM "PostingTestLine" WHERE "journalId"=(SELECT "id" FROM "PostingTestHeader" WHERE "postingKey"=?) ORDER BY "ordinal"'
      ).bind(postingKey).all();
      const outbox = await env.DB.prepare(
        'SELECT "eventOrdinal","eventKey","eventType","eventSchemaVersion","aggregateType","aggregateId","payloadJson","deliveryStatus" FROM "PostingTestOutbox" WHERE "journalId"=(SELECT "id" FROM "PostingTestHeader" WHERE "postingKey"=?) ORDER BY "eventOrdinal"'
      ).bind(postingKey).all();
      return json({ header, lines: lines.results, outbox: outbox.results });
    }

    return json({ error: "NOT_FOUND" }, 404);
  },
};
