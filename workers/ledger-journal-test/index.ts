// Test-only Worker for exercising the real journal domain validator/canonicalizer
// against Wrangler/workerd's local D1 batch implementation.
// This is not imported by the application and must never be deployed.
import {
  canonicalizeJournalDraft,
  validateBalancedJournal,
  type JournalDraftInput,
} from "../../src/lib/finance/ledger-journal";

type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<{ meta: { changes: number } }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
};
type D1Binding = {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<Array<{ meta: { changes: number } }>>;
};
type Env = { DB: D1Binding };
type PostBody = { draft?: unknown; failAt?: number };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function statement(env: Env, sql: string, ...values: unknown[]) {
  return env.DB.prepare(sql).bind(...values);
}

function getValidatedDraft(input: unknown) {
  const canonicalized = canonicalizeJournalDraft(input);
  if (!canonicalized.ok) return canonicalized;
  const validation = validateBalancedJournal(input);
  if (!validation.ok) return validation;
  return {
    ok: true as const,
    draft: input as JournalDraftInput,
    canonical: canonicalized.canonical,
    validation,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return json({ ok: row?.ok === 1 });
    }

    if (url.pathname === "/post" && request.method === "POST") {
      let body: PostBody;
      try {
        body = await request.json() as PostBody;
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      if (
        body.failAt !== undefined &&
        (!Number.isInteger(body.failAt) || ![0, 1, 2, 3, 4].includes(body.failAt))
      ) {
        return json({ error: "INVALID_FAILURE_POINT" }, 400);
      }

      const validated = getValidatedDraft(body.draft);
      if (!validated.ok) return json({ error: validated.code }, 400);
      const { draft, canonical: fingerprint, validation } = validated;
      const lines = draft.lines;
      // This token proves which request inserted the DRAFT header. A retry that
      // collides on idempotency cannot append lines to an existing DRAFT row.
      const postingToken = crypto.randomUUID();

      const statements = [
        statement(env,
          'INSERT INTO "JournalTestHeader" ("id","sourceId","idempotencyKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES (?,?,?,?,?,\'DRAFT\',?,?) ON CONFLICT("idempotencyKey") DO NOTHING',
          draft.journalId, draft.sourceId, draft.idempotencyKey, fingerprint, postingToken,
          validation.debitTotalIrr, validation.creditTotalIrr),
        ...lines.map((line, ordinal) => statement(env,
          'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "JournalTestHeader" WHERE "id"=? AND "fingerprint"=? AND "postingToken"=? AND "status"=\'DRAFT\')',
          draft.journalId + ":" + ordinal, draft.journalId, ordinal, line.accountId,
          line.side, line.amountIrr, line.sourceRecordId, draft.journalId, fingerprint, postingToken)),
        statement(env,
          'UPDATE "JournalTestHeader" SET "status"=\'POSTED\' WHERE "id"=? AND "fingerprint"=? AND "postingToken"=? AND "status"=\'DRAFT\' AND (SELECT COUNT(*) FROM "JournalTestLine" WHERE "journalId"=?)=?',
          draft.journalId, fingerprint, postingToken, draft.journalId, lines.length),
      ];

      if (body.failAt && body.failAt > 0) {
        const failure = statement(env,
          'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") VALUES (?,?,?,?,?,?,?)',
          draft.journalId + ":injected-failure", draft.journalId, 999,
          "invalid-test-account", "DEBIT", -1, draft.sourceId);
        statements.splice(body.failAt, 0, failure);
      }

      try {
        const results = await env.DB.batch(statements);
        const header = await env.DB.prepare(
          'SELECT "id","fingerprint","status","debitTotal","creditTotal" FROM "JournalTestHeader" WHERE "idempotencyKey"=?'
        ).bind(draft.idempotencyKey).first<{
          id: string; fingerprint: string; status: string;
          debitTotal: number; creditTotal: number;
        }>();

        if (!header || header.fingerprint !== fingerprint) {
          return json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
        }

        const headerChanges = results[0]?.meta.changes;
        if (headerChanges !== 0 && headerChanges !== 1) {
          return json({ error: "PERSISTED_JOURNAL_INVARIANT_VIOLATION" }, 500);
        }
        const created = headerChanges === 1;
        if (!created && header.status !== "POSTED") {
          return json({ error: "INCOMPLETE_EXISTING" }, 409);
        }

        const lineResults = results.slice(1, lines.length + 1);
        const postedResult = results[lines.length + 1];
        if (
          results.length !== lines.length + 2 ||
          (created && lineResults.some(result => result.meta.changes !== 1)) ||
          (created && postedResult?.meta.changes !== 1) ||
          header.status !== "POSTED"
        ) {
          return json({ error: "PERSISTED_JOURNAL_INVARIANT_VIOLATION" }, 500);
        }

        const persisted = await env.DB.prepare(
          'SELECT COUNT(*) AS "lineCount", COALESCE(SUM(CASE WHEN "side"=\'DEBIT\' THEN "amount" ELSE 0 END),0) AS "debitTotal", COALESCE(SUM(CASE WHEN "side"=\'CREDIT\' THEN "amount" ELSE 0 END),0) AS "creditTotal" FROM "JournalTestLine" WHERE "journalId"=?'
        ).bind(header.id).first<{
          lineCount: number; debitTotal: number; creditTotal: number;
        }>();
        if (
          !persisted ||
          persisted.lineCount !== lines.length ||
          persisted.debitTotal !== validation.debitTotalIrr ||
          persisted.creditTotal !== validation.creditTotalIrr ||
          header.debitTotal !== validation.debitTotalIrr ||
          header.creditTotal !== validation.creditTotalIrr
        ) {
          return json({ error: "PERSISTED_JOURNAL_INVARIANT_VIOLATION" }, 500);
        }

        return json({ ok: true, created, status: header.status });
      } catch {
        return json({ error: "BATCH_ROLLED_BACK" }, 500);
      }
    }

    if (url.pathname === "/seed-incomplete" && request.method === "POST") {
      let body: PostBody;
      try {
        body = await request.json() as PostBody;
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      const validated = getValidatedDraft(body.draft);
      if (!validated.ok) return json({ error: validated.code }, 400);
      const { draft, canonical, validation } = validated;
      await env.DB.prepare(
        'INSERT INTO "JournalTestHeader" ("id","sourceId","idempotencyKey","fingerprint","postingToken","status","debitTotal","creditTotal") VALUES (?,?,?,?,?,\'DRAFT\',?,?)'
      ).bind(draft.journalId, draft.sourceId, draft.idempotencyKey, canonical,
        "seeded-incomplete", validation.debitTotalIrr, validation.creditTotalIrr).run();
      return json({ ok: true, seeded: true });
    }

    if (url.pathname === "/inspect" && request.method === "GET") {
      const key = url.searchParams.get("key");
      if (!key) return json({ error: "MISSING_KEY" }, 400);
      const header = await env.DB.prepare(
        'SELECT "id","sourceId","idempotencyKey","fingerprint","status","debitTotal","creditTotal" FROM "JournalTestHeader" WHERE "idempotencyKey"=?'
      ).bind(key).first();
      const lines = await env.DB.prepare(
        'SELECT "id","journalId","ordinal","accountId","side","amount","sourceId" FROM "JournalTestLine" WHERE "journalId"=(SELECT "id" FROM "JournalTestHeader" WHERE "idempotencyKey"=?) ORDER BY "ordinal"'
      ).bind(key).all();
      return json({ header, lines: lines.results });
    }

    return json({ error: "NOT_FOUND" }, 404);
  },
};
