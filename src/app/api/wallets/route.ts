import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { getTechnicianFromSession } from "@/lib/auth";
import { releaseWalletTransaction } from "@/lib/wallet-release";
import { shouldUseLegacyWalletReleaseFallback } from "@/lib/wallet-release-policy";
import { maskWalletMoney } from "@/lib/money/read-provenance";

// GET /api/wallets
// Returns the wallet + recent transactions for the authenticated technician.
// technicianId is derived from the session — the query param is IGNORED (BOLA protection).
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  // Only TECHNICIAN or ADMIN can view a wallet
  if (session.role !== "TECHNICIAN" && session.role !== "ADMIN") {
    return noStoreJson({ error: "دسترسی مجاز نیست" }, { status: 403 });
  }

  let technicianId: string;
  if (session.role === "ADMIN") {
    // Admin may pass technicianId in query for inspection
    const url = new URL(req.url);
    const q = url.searchParams.get("technicianId");
    if (!q) return noStoreJson({ error: "technicianId is required" }, { status: 400 });
    technicianId = q;
  } else {
    const tech = await getTechnicianFromSession(session);
    if (!tech) return noStoreJson({ error: "پروفایل مکانیک یافت نشد" }, { status: 403 });
    technicianId = tech.id;
  }

  // Atomically initialize a missing wallet. A find-then-create sequence can
  // race with prepay initialization or another first-time wallet read.
  const db = await getDbForLib();
  const wallet = await db.wallet.upsert({
    where: { technicianId },
    create: { technicianId, financialUnitStatus: "UNVERIFIED" },
    update: {},
    include: {
      transactions: { orderBy: { createdAt: "desc" }, take: 50 },
      withdrawals: { orderBy: { requestedAt: "desc" }, take: 20 },
    },
  });

  // Transitional fallback: keep the legacy GET-triggered release until the
  // dedicated scheduled Worker has been deployed and verified. Once
  // WALLET_RELEASE_SCHEDULED=true is set on this app Worker, escrow releases
  // are performed only by the scheduled Worker, not by a read request.
  if (shouldUseLegacyWalletReleaseFallback()) {
    const now = new Date();
    const releasable = wallet.transactions.filter(
      (t) => t.status === "PENDING" && t.holdUntil && t.holdUntil.getTime() <= now.getTime()
    );
    for (const transaction of releasable) {
      // A GET request must never promote or release legacy/unverified money.
      if (wallet.financialUnitStatus !== "VERIFIED_IRR" ||
          transaction.financialUnitStatus !== "VERIFIED_IRR") continue;
      await releaseWalletTransaction(db, wallet.id, transaction.id, now);
    }
  }

  const fresh = await db.wallet.findUnique({
    where: { technicianId },
    include: {
      transactions: { orderBy: { createdAt: "desc" }, take: 50 },
      withdrawals: { orderBy: { requestedAt: "desc" }, take: 20 },
    },
  });

  return noStoreJson(fresh ? maskWalletMoney(fresh) : null);
}
