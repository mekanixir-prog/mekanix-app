import { PARTICIPANT_USER_SELECT } from "@/lib/user-select";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { getCustomerFromSession, getTechnicianFromSession } from "@/lib/auth";
import { wantsLite, liteResponse } from "@/lib/lite-response";
import { maskJobFinancialData } from "@/lib/money/financial-read-mask";
import { findLegacyPrepayEvidenceJobIds } from "@/lib/prepay-reconciliation";

const include = {
  request: { include: { customer: { include: { user: { select: PARTICIPANT_USER_SELECT } } }, vehicle: true } },
  technician: { include: { user: { select: PARTICIPANT_USER_SELECT }, specialties: true } },
  parts: true,
  diagnosisRecords: true,
  invoice: true,
  reviews: true,
  messages: { include: { fromUser: { select: PARTICIPANT_USER_SELECT } }, orderBy: { createdAt: "asc" } },
  tracking: { orderBy: { ts: "asc" } },
} as const;

async function GETHandler(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  if (!["CUSTOMER", "TECHNICIAN", "ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }

  const url = new URL(req.url);
  const status = url.searchParams.get("status");

  const where: any = {};
  if (status) where.status = status;

  // BOLA protection: derive customer/technician from session, NEVER from query
  if (session.role === "CUSTOMER") {
    const customer = await getCustomerFromSession(session);
    if (!customer) return NextResponse.json({ error: "پروفایل مشتری یافت نشد" }, { status: 403 });
    where.request = { customerId: customer.id };
  } else if (session.role === "TECHNICIAN") {
    const technician = await getTechnicianFromSession(session);
    if (!technician) return NextResponse.json({ error: "پروفایل مکانیک یافت نشد" }, { status: 403 });
    where.technicianId = technician.id;
  }
  // ADMIN: no filter — sees all jobs

  const db = await getDbForLib();
  const list = await db.job.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include,
  });
  const lite = wantsLite(req);
  const prepayEvidenceJobIds = await findLegacyPrepayEvidenceJobIds(db, list);
  const maskedList = list.map((job) => maskJobFinancialData(
    job as unknown as Record<string, unknown>,
    prepayEvidenceJobIds.has(job.id),
  ));
  return NextResponse.json(liteResponse(maskedList, lite));
}


export const GET = withNoStore(GETHandler);
