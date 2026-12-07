// Test-only Worker for exercising D1 batch semantics with Wrangler/workerd.
// This is not imported by the application and must never be deployed.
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
type PostBody = {
  journalId: string;
  sourceId: string;
  idempotencyKey: string;
  fingerprint: string;
  amountIrr: number;
  failAt?: number;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function valid(body: PostBody): boolean {
  return (
    typeof body.journalId === "string" && body.journalId.trim().length > 0 &&
    typeof body.sourceId === "string" && body.sourceId.trim().length > 0 &&
    typeof body.idempotencyKey === "string" && body.idempotencyKey.trim().length > 0 &&
    typeof body.fingerprint === "string" && body.fingerprint.trim().length > 0 &&
    typeof body.amountIrr === "number" &&
    Number.isSafeInteger(body.amountIrr) && body.amountIrr > 0 &&
    (body.failAt === undefined || [1, 2, 3, 4].includes(body.failAt))
  );
}

function statement(env: Env, sql: string, ...values: unknown[]) {
  return env.DB.prepare(sql).bind(...values);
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
      if (!valid(body)) return json({ error: "INVALID_DRAFT" }, 400);

      const lines = [
        { id: body.journalId + ":debit", ordinal: 0, accountId: "gateway-clearing", side: "DEBIT" },
        { id: body.journalId + ":credit", ordinal: 1, accountId: "customer-advance-liability", side: "CREDIT" },
      ] as const;

      const statements = [
        statement(env,
          'INSERT INTO "JournalTestHeader" ("id","sourceId","idempotencyKey","fingerprint","status","debitTotal","creditTotal") VALUES (?,?,?,? ,\\'DRAFT\\',?,?) ON CONFLICT("idempotencyKey") DO NOTHING',
          body.journalId, body.sourceId, body.idempotencyKey, body.fingerprint, body.amountIrr, body.amountIrr),
        ...lines.map(line => statement(env,
          'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "JournalTestHeader" WHERE "id"=? AND "fingerprint"=? AND "status"=\\'DRAFT\\')',
          line.id, body.journalId, line.ordinal, line.accountId, line.side, body.amountIrr, body.sourceId, body.journalId, body.fingerprint)),
        statement(env,
          'UPDATE "JournalTestHeader" SET "status"=\\'POSTED\\' WHERE "id"=? AND "fingerprint"=? AND "status"=\\'DRAFT\\' AND (SELECT COUNT(*) FROM "JournalTestLine" WHERE "journalId"=?)=2',
          body.journalId, body.fingerprint, body.journalId),
      ];

      if (body.failAt) {
        const failure = statement(env,
          'INSERT INTO "JournalTestLine" ("id","journalId","ordinal","accountId","side","amount","sourceId") VALUES (?,?,?,?,?,?,?)',
          body.journalId + ":injected-failure", body.journalId, 99, "invalid-test-account", "DEBIT", -1, body.sourceId);
        statements.splice(body.failAt, 0, failure);
      }

      try {
        const results = await env.DB.batch(statements);
        const header = await env.DB.prepare(
          'SELECT "id","fingerprint","status","debitTotal","creditTotal" FROM "JournalTestHeader" WHERE "idempotencyKey"=?'
        ).bind(body.idempotencyKey).first<{ id: string; fingerprint: string; status: string; debitTotal: number; creditTotal: number }>();

        if (!header || header.fingerprint !== body.fingerprint) {
          return json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
        }
        const created = results[0]?.meta.changes === 1;
        return json({ ok: true, created, status: header.status });
      } catch (error) {
        return json({ error: "BATCH_ROLLED_BACK", detail: error instanceof Error ? error.message : String(error) }, 500);
      }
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
