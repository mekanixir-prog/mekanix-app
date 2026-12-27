import { NextResponse } from "next/server";

// The legacy three-tier VipPlan catalogue is retired. Annual passenger/heavy
// prices live in CommercialPolicy, but sales remain unavailable until the
// annual entitlement, verified payment and refund lifecycle is rebuilt.
export async function GET() {
  return NextResponse.json([]);
}
