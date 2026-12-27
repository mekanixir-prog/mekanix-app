import { NextResponse } from "next/server";
import { CareRecordValidationError, readCareJsonRequest } from "@/lib/care-record-validation";
import { getDbForLib } from "@/lib/db-access";
import { noStoreJson, noStoreResponse, requireAuth } from "@/lib/api-helpers";
import { requireRole } from "@/lib/auth";
import { maskFinancialFields } from "@/lib/money/financial-read-mask";
import { createCarePackageWithAudit } from "@/lib/admin-audit-atomic";

export async function GET(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return noStoreResponse(session);
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return noStoreResponse(forbidden);
  const packages = await db.servicePackage.findMany({ include: { items: true }, orderBy: { order: "asc" } });
  return noStoreJson(packages.map((pkg) => maskFinancialFields(pkg, ["basePrice"])));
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
  const pkg = await createCarePackageWithAudit(db, {
    name: input.name as string,
    nameFa: (input.nameFa as string | undefined) || (input.name as string),
    description: (input.description as string | null | undefined) ?? null,
    category: (input.category as string | undefined) || "periodic",
    // ServicePackage.basePrice is a legacy, non-authoritative field. All customer tariffs come from the versioned IRR rate card.
    basePrice: 0,
    order: (input.order as number | undefined) || 0,
  }, { id: session.userId, role: session.role }, req);
  return noStoreJson(maskFinancialFields(pkg, ["basePrice"]));
}
