import { PARTICIPANT_USER_SELECT } from "@/lib/user-select";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { getCustomerFromSession, getTechnicianFromSession } from "@/lib/auth";
import { wantsLite, liteResponse } from "@/lib/lite-response";
import { maskJobFinancialData } from "@/lib/money/financial-read-mask";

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

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  if (!["CUSTOMER", "TECHNICIAN", "ADMIN"].includes(session.role)) {
    return noStoreJson({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }

  const url = new URL(req.url);
  const status = url.searchParams.get("status");

  const where: any = {};
  if (status) where.status = status;

  // BOLA protection: derive customer/technician from session, NEVER from query
  if (session.role === "CUSTOMER") {
    const customer = await getCustomerFromSession(session);
    if (!customer) return noStoreJson({ error: "پروفایل مشتری یافت نشد" }, { status: 403 });
    where.request = { customerId: customer.id };
  } else if (session.role === "TECHNICIAN") {
    const technician = await getTechnicianFromSession(session);
    if (!technician) return noStoreJson({ error: "پروفایل مکانیک یافت نشد" }, { status: 403 });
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
  const maskedList = list.map((job) => maskJobFinancialData(job as unknown as Record<string, unknown>));
  return noStoreJson(liteResponse(maskedList, lite));
}
