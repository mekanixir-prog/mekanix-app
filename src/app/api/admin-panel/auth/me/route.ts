import { withNoStore } from "@/lib/api-helpers";
import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getAdminFromRequest } from "@/lib/admin-auth";

async function GETHandler(req: Request) {
  const session = await getAdminFromRequest(req);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = await getDbForLib();
  const admin = await db.adminUser.findUnique({ where: { id: session.adminId }, select: { id: true, username: true, name: true, email: true, role: true } });
  return NextResponse.json({ admin });
}


export const GET = withNoStore(GETHandler);
