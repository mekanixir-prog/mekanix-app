import { NextResponse } from "next/server";
import { CareRecordValidationError, readCareJsonRequest } from "@/lib/care-record-validation";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { requireRole } from "@/lib/auth";
import { maskFinancialFields } from "@/lib/money/financial-read-mask";
import { createCarePackageWithAudit } from "@/lib/admin-audit-atomic";

export async function GET(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return forbidden;
  const packages = await db.servicePackage.findMany({ include: { items: true }, orderBy: { order: "asc" } });
  return NextResponse.json(packages.map((pkg) => maskFinancialFields(pkg, ["basePrice"])));
}

export async function POST(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return forbidden;
  let body: unknown;
  try {
    body = await readCareJsonRequest(req, 16 * 1024);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof CareRecordValidationError ? error.message : "بدنه درخواست نامعتبر است" },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "بدنه درخواست نامعتبر است" }, { status: 400 });
  }
  const pkg = await createCarePackageWithAudit(db, { name: body.name, nameFa: body.nameFa || body.name, description: body.description ?? null, category: body.category || "periodic", basePrice: body.basePrice || 0, order: body.order || 0 }, { id: session.userId, role: session.role }, req);
  return NextResponse.json(maskFinancialFields(pkg, ["basePrice"]));
}
