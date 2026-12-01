import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { requireRole } from "@/lib/auth";
import { maskFinancialFields } from "@/lib/money/financial-read-mask";
import { createCarePackageWithAudit } from "@/lib/admin-audit-atomic";

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) {
    session.headers.set("Cache-Control", "no-store");
    return session;
  }
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) {
    forbidden.headers.set("Cache-Control", "no-store");
    return forbidden;
  }
  const packages = await db.servicePackage.findMany({ include: { items: true }, orderBy: { order: "asc" } });
  return noStoreJson(packages.map((pkg) => maskFinancialFields(pkg, ["basePrice"])), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: Request) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return forbidden;
  const body = await req.json();
  const pkg = await createCarePackageWithAudit(db, { name: body.name, nameFa: body.nameFa || body.name, description: body.description ?? null, category: body.category || "periodic", basePrice: body.basePrice || 0, order: body.order || 0 }, { id: session.userId, role: session.role }, req);
  return noStoreJson(maskFinancialFields(pkg, ["basePrice"]));
}
