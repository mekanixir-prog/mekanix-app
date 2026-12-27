import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/no-store";

// The legacy plan-based subscription endpoint is retired. Verified paid
// entitlements are not created through mutable VipPlan price rows.
async function POSTHandler(_request: Request) {
  return new NextResponse(null, { status: 404 });
}

export const POST = withNoStore(POSTHandler);
