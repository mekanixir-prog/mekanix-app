import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";

/**
 * Prepayment is intentionally unavailable until the verified receipt,
 * customer-advance liability, invoice application, and gross-first settlement
 * lifecycle is implemented.
 *
 * The removed legacy writer allocated commission and technician wallet
 * earnings at prepayment time, before final invoice settlement. Do not restore
 * it behind an environment flag: the domain contract must be implemented first.
 */
async function POSTHandler(req: Request) {
  // Keep the simulator unavailable in production.
  if (process.env.NODE_ENV === "production") {
    return new NextResponse(null, { status: 404 });
  }

  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  if (session.role !== "CUSTOMER" && session.role !== "ADMIN") {
    return NextResponse.json(
      { error: "فقط مشتری می‌تواند پیش‌پرداخت را ثبت کند" },
      { status: 403 },
    );
  }

  return NextResponse.json(
    {
      error: "ثبت پیش‌پرداخت تا تکمیل رسید تأییدشده و اعمال اعتبار روی فاکتور مسدود است",
      code: "PREPAY_SETTLEMENT_NOT_IMPLEMENTED",
    },
    { status: 503 },
  );
}


export const POST = withNoStore(POSTHandler);
