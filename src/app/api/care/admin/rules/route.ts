import { NextResponse } from "next/server";
import { CareRecordValidationError, readCareJsonRequest } from "@/lib/care-record-validation";
import { getDbForLib } from "@/lib/db-access";
import { noStoreJson, noStoreResponse, requireAuth } from "@/lib/api-helpers";
import { requireRole } from "@/lib/auth";
import { createMaintenanceRuleWithAudit } from "@/lib/admin-audit-atomic";

export async function GET(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return noStoreResponse(session);
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return noStoreResponse(forbidden);
  const rules = await db.maintenanceRule.findMany({ orderBy: { brand: "asc" } });
  return noStoreJson(rules);
}

export async function POST(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return noStoreResponse(session);
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return noStoreResponse(forbidden);
  let body: unknown;
  try {
    body = await readCareJsonRequest(req, 16 * 1024);
  } catch (error) {
    return noStoreJson(
      { error: error instanceof CareRecordValidationError ? error.message : "بدنه درخواست نامعتبر است" },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return noStoreJson({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const rule = await createMaintenanceRuleWithAudit(db, {
    brand: input.brand as string,
    model: (input.model as string | null | undefined) ?? null,
    yearFrom: (input.yearFrom as number | null | undefined) ?? null,
    yearTo: (input.yearTo as number | null | undefined) ?? null,
    engine: (input.engine as string | null | undefined) ?? null,
    mileageInterval: (input.mileageInterval as number | null | undefined) ?? null,
    timeInterval: (input.timeInterval as number | null | undefined) ?? null,
    category: input.category as string,
    priority: (input.priority as string | undefined) || "REQUIRED",
    version: (input.version as string | undefined) || "1.0",
  }, { id: session.userId, role: session.role }, req);
  return noStoreJson(rule);
}
