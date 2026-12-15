// Test-only Worker: exercise the real PrismaD1 adapter against Wrangler local D1.
// Not imported by the application and not intended for deployment.
import { PrismaClient } from "./generated";
import { PrismaD1 } from "@prisma/adapter-d1";
type D1Database = Extract<
  ConstructorParameters<typeof PrismaD1>[0],
  { prepare: (...args: never[]) => unknown }
>;

type Env = { DB: D1Database };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function prismaFor(env: Env) {
  return new PrismaClient({ adapter: new PrismaD1(env.DB) });
}

function isSafePositiveIrr(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return false;
  try {
    const parsed = BigInt(value);
    return parsed <= BigInt(Number.MAX_SAFE_INTEGER);
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return json({ ok: row?.ok === 1 });
    }

    if (url.pathname === "/roundtrip" && request.method === "POST") {
      let body: { id?: unknown; amountIrr?: unknown; idempotencyKey?: unknown };
      try {
        body = await request.json() as typeof body;
      } catch {
        return json({ error: "INVALID_JSON" }, 400);
      }
      if (
        typeof body.id !== "string" || !body.id.trim() ||
        typeof body.idempotencyKey !== "string" || !body.idempotencyKey.trim() ||
        !isSafePositiveIrr(body.amountIrr)
      ) {
        return json({ error: "INVALID_PROBE_INPUT" }, 400);
      }

      const prisma = prismaFor(env);
      try {
        const inputAmount = BigInt(body.amountIrr);
        await prisma.prismaD1BigIntProbe.create({
          data: {
            id: body.id,
            amountIrr: inputAmount,
            idempotencyKey: body.idempotencyKey,
          },
        });
        const stored = await prisma.prismaD1BigIntProbe.findUnique({
          where: { id: body.id },
          select: { id: true, amountIrr: true, idempotencyKey: true },
        });
        if (!stored || stored.amountIrr !== inputAmount) {
          return json({ error: "BIGINT_ROUNDTRIP_MISMATCH" }, 500);
        }
        return json({
          ok: true,
          created: true,
          id: stored.id,
          amountIrr: stored.amountIrr.toString(),
          idempotencyKey: stored.idempotencyKey,
          runtimeType: typeof stored.amountIrr,
        });
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error
          ? String((error as { code: unknown }).code)
          : "";
        if (code === "P2002") return json({ error: "UNIQUE_CONSTRAINT_ENFORCED" }, 409);
        return json({
          error: "PRISMA_D1_OPERATION_FAILED",
          detail: error instanceof Error ? error.message : String(error),
        }, 500);
      } finally {
        await prisma.$disconnect();
      }
    }

    if (url.pathname === "/read" && request.method === "GET") {
      const id = url.searchParams.get("id");
      if (!id) return json({ error: "MISSING_ID" }, 400);
      const prisma = prismaFor(env);
      try {
        const stored = await prisma.prismaD1BigIntProbe.findUnique({
          where: { id },
          select: { id: true, amountIrr: true, idempotencyKey: true },
        });
        if (!stored) return json({ error: "NOT_FOUND" }, 404);
        return json({
          ok: true,
          id: stored.id,
          amountIrr: stored.amountIrr.toString(),
          idempotencyKey: stored.idempotencyKey,
          runtimeType: typeof stored.amountIrr,
        });
      } catch (error) {
        return json({
          error: "PRISMA_D1_READ_FAILED",
          detail: error instanceof Error ? error.message : String(error),
        }, 500);
      } finally {
        await prisma.$disconnect();
      }
    }

    return json({ error: "NOT_FOUND" }, 404);
  },
};
