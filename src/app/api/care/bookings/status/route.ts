import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";

// GET /api/care/bookings/status?key=...
// Read-only proof used by the offline reconciliation center. A booking row
// alone is not enough: its frozen pricing snapshot and creation event must
// also be present and linked to the same booking.
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const key = new URL(req.url).searchParams.get("key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    return noStoreJson({ error: "کلید رزرو نامعتبر است" }, { status: 400 });
  }

  const db = await getDbForLib();
  const booking = await db.serviceBooking.findUnique({
    where: { idempotencyKey: key },
    select: {
      id: true,
      code: true,
      userId: true,
      requestFingerprint: true,
      pricingSnapshotId: true,
    },
  });

  if (!booking) {
    return noStoreJson({ state: "NOT_COMMITTED", retryAllowed: true });
  }
  if (booking.userId !== session.userId) {
    return noStoreJson({ state: "KEY_CONFLICT" }, { status: 409 });
  }

  const [snapshot, event] = await Promise.all([
    db.pricingSnapshot.findUnique({
      where: { bookingId: booking.id },
      select: { id: true, bookingId: true },
    }),
    db.serviceTimelineEvent.findUnique({
      where: { idempotencyKey: `care-booking:${key}:created` },
      select: { id: true, bookingId: true },
    }),
  ]);

  if (
    !snapshot ||
    snapshot.bookingId !== booking.id ||
    snapshot.id !== booking.pricingSnapshotId ||
    !event ||
    event.bookingId !== booking.id
  ) {
    return noStoreJson(
      { state: "RECONCILIATION_REQUIRED", bookingCode: booking.code },
      { status: 409 }
    );
  }

  return noStoreJson({
    state: "COMMITTED",
    booking: { id: booking.id, code: booking.code },
  });
}
