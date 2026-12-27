import { PARTICIPANT_USER_SELECT } from "@/lib/user-select";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { requireJobParticipant } from "@/lib/auth";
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

async function GETHandler(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const { id } = await params;
  const access = await requireJobParticipant(session, id);
  if (access) return access;

  const db = await getDbForLib();
  const job = await db.job.findUnique({ where: { id }, include });
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const prepayEvidenceJobIds = await findLegacyPrepayEvidenceJobIds(db, [job]);
  return NextResponse.json(maskJobFinancialData(
    job as unknown as Record<string, unknown>,
    prepayEvidenceJobIds.has(job.id),
  ));
}


export const GET = withNoStore(GETHandler);
