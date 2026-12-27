import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { maskFinancialFields } from "@/lib/money/financial-read-mask";
import { getPricingRateCard } from "@/lib/pricing-rate-card";

// List all active VIP plans (sorted by order) — public, no auth required.
export async function GET() {
  // The legacy Silver/Gold/Platinum catalogue is not the approved annual
  // passenger/heavy VIP product. Keep it hidden until the canonical rate-card
  // VIP policy and subscription lifecycle are explicitly enabled.
  const rateCard = await getPricingRateCard();
  if (!rateCard.vip.enabled) return NextResponse.json([]);

  const db = await getDbForLib();
  const plans = await db.vipPlan.findMany({
    where: { active: true },
    orderBy: { order: "asc" },
    include: { subscriptions: false },
  });
  return NextResponse.json(plans.map((plan) => maskFinancialFields(plan, ["priceIrr"])));
}
