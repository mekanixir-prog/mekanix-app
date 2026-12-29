import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { dispatchLedgerOutboxBatch } from "@/lib/finance/ledger-outbox-dispatcher";
import { dispatchFinancialPostingTasks } from "@/lib/finance/financial-posting-task-dispatcher";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: NextRequest): boolean {
  const expected = process.env.MEKANIX_FINANCIAL_OUTBOX_DISPATCH_SECRET;
  if (!expected || expected.length < 32) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const supplied = header.slice("Bearer ".length);
  const expectedBytes = Buffer.from(expected, "utf8");
  const suppliedBytes = Buffer.from(supplied, "utf8");
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  let limit = 25;
  try {
    const body = await request.json();
    if (body && typeof body === "object" && "limit" in body) {
      if (!Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 100) {
        return NextResponse.json({ error: "OUTBOX_BATCH_LIMIT_INVALID" }, { status: 400 });
      }
      limit = body.limit;
    }
  } catch {
    // An empty request body is valid; the default batch size is used.
  }

  try {
    const db = await getDbForLib();
    const sourcePostingTasks = await dispatchFinancialPostingTasks(db, { limit });
    const ledgerOutbox = await dispatchLedgerOutboxBatch(db, { limit });
    return NextResponse.json({ sourcePostingTasks, ledgerOutbox }, { status: 200 });
  } catch {
    return NextResponse.json({ error: "FINANCIAL_LEDGER_DISPATCH_UNAVAILABLE" }, {
      status: 503,
      headers: { "Retry-After": "30" },
    });
  }
}
