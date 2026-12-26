import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { isSafeStoredIrrAmount, maskFinancialFields, sumVerifiedPositiveIrrAmounts } from "@/lib/money/financial-read-mask";

// GET: list user's referrals + stats.
// referrerId is derived from the session — the `userId` query param is IGNORED (BOLA protection).
async function GETHandler(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const userId = session.userId;
  const db = await getDbForLib();

  const referrals = await db.referral.findMany({
    where: { referrerId: userId },
    orderBy: { createdAt: "desc" },
    include: { referredUser: { select: { name: true, avatar: true } } },
  });
  const allRewardsVerified = referrals.every((referral) => referral.financialUnitStatus === "VERIFIED_IRR" && referral.rewardAmount !== null && referral.rewardAmount !== undefined && isSafeStoredIrrAmount(referral.rewardAmount) && Number(referral.rewardAmount) >= 0);
  const safeReferrals = referrals.map((referral) => ({
    ...maskFinancialFields(referral, ["rewardAmount"]),
    // Defense-in-depth: never serialize the full referred User ORM record.
    referredUser: referral.referredUser ? { name: referral.referredUser.name, avatar: referral.referredUser.avatar } : null,
  }));
  const stats = {
    total: referrals.length,
    signedUp: referrals.filter((r) => r.status === "signed_up" || r.status === "first_job" || r.status === "rewarded").length,
    firstJob: referrals.filter((r) => r.status === "first_job" || r.status === "rewarded").length,
    earned: allRewardsVerified
      ? sumVerifiedPositiveIrrAmounts(referrals.filter((r) => r.rewardClaimed).map((r) => r.rewardAmount))
      : null,
    available: allRewardsVerified
      ? sumVerifiedPositiveIrrAmounts(referrals.filter((r) => r.status === "first_job" && !r.rewardClaimed).map((r) => r.rewardAmount))
      : null,
  };
  return NextResponse.json({ referrals: safeReferrals, stats });
}

// POST: get-or-create a referral code for the authenticated user.
// referrerId is derived from the session — NEVER from request body.
async function POSTHandler(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const userId = session.userId;
  const db = await getDbForLib();

  // Check if user already has a referral code
  const existing = await db.referral.findFirst({ where: { referrerId: userId } });
  if (existing) return NextResponse.json({ code: existing.code });

  // Generate a unique code based on user's phone/name
  const user = await db.user.findUnique({ where: { id: userId } });
  const prefix = user?.name?.slice(0, 3).toUpperCase() ?? "MEK";
  const code = `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
  const referral = await db.referral.create({
    data: { code, referrerId: userId, status: "pending" },
  });
  return NextResponse.json({ code: referral.code });
}

// PATCH: claim a reward. The referralId must belong to the authenticated user (referrer).
// Prevents self-referral: the referrer and referredUser must be different.
async function PATCHHandler(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { referralId, action } = body;
  if (action !== "claim" || typeof referralId !== "string" || !referralId) {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const db = await getDbForLib();

  // BOLA: the referral must belong to this user (as the referrer)
  const referral = await db.referral.findUnique({ where: { id: referralId } });
  if (!referral) return NextResponse.json({ error: "Referral not found" }, { status: 404 });
  if (referral.referrerId !== session.userId) {
    return NextResponse.json({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }

  // Self-referral prevention
  if (referral.referredUserId && referral.referredUserId === session.userId) {
    return NextResponse.json({ error: "ارجاع به خود مجاز نیست" }, { status: 400 });
  }

  if (referral.financialUnitStatus !== "VERIFIED_IRR" || !isSafeStoredIrrAmount(referral.rewardAmount) || Number(referral.rewardAmount) <= 0) {
    return NextResponse.json({ error: "منشأ مالی پاداش ارجاع تأیید نشده است", code: "REFERRAL_REWARD_PROVENANCE_UNVERIFIED" }, { status: 409 });
  }

  if (referral.status !== "first_job" || referral.rewardClaimed) {
    return NextResponse.json({ error: "این پاداش قابل دریافت نیست" }, { status: 400 });
  }

  // Claiming a reward without atomically crediting the verified wallet and
  // writing its immutable ledger entry would falsely report a settlement.
  // Keep this mutation closed until the owner approves the accounting contract
  // and the Prisma/D1 atomic settlement implementation is available.
  return NextResponse.json(
    {
      error: "تسویهٔ پاداش معرفی هنوز آماده نیست؛ تا تکمیل ثبت اتمیک اعتبار کیف پول، امکان دریافت وجود ندارد",
      code: "REFERRAL_REWARD_SETTLEMENT_NOT_IMPLEMENTED",
    },
    { status: 409 },
  );
}


export const GET = withNoStore(GETHandler);
export const POST = withNoStore(POSTHandler);
export const PATCH = withNoStore(PATCHHandler);
