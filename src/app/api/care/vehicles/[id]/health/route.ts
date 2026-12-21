import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth, withNoStore } from "@/lib/api-helpers";
import { requireVehicleOwner } from "@/lib/auth";

async function GETHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const db = await getDbForLib();
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  const { id: vehicleId } = await ctx.params;
  const access = await requireVehicleOwner(session, vehicleId);
  if (access) return access;

  const reports = await db.vehicleHealthReport.findMany({
    where: { vehicleId },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  const careProfile = await db.vehicleCareProfile.findUnique({ where: { vehicleId } });

  return NextResponse.json({
    currentScore: careProfile?.healthScore ?? 100,
    reports,
  });
}


export const GET = withNoStore(GETHandler);
