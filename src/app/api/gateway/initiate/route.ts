import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/no-store";

// The legacy VipPlan.priceIrr simulator is intentionally disabled. It cannot
// authorize a payment; a future annual VIP flow must price from CommercialPolicy.
async function POSTHandler(_request: Request) {
  return new NextResponse(null, { status: 404 });
}

export const POST = withNoStore(POSTHandler);
