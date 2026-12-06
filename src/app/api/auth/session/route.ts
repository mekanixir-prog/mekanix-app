import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { getSessionFromRequest } from "@/lib/auth";
import { maskTechnicianFinancialData } from "@/lib/money/financial-read-mask";

const TECHNICIAN_INCLUDE = {
  specialties: true,
  certifications: true,
  serviceAreas: true,
} as const;

function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}


function maskSessionFinancialData<T extends { technician?: unknown }>(user: T): T {
  const technician = user.technician;
  if (!technician || typeof technician !== "object") return user;
  return {
    ...user,
    technician: maskTechnicianFinancialData(technician as Record<string, unknown>),
  };
}

// Safe user select — NEVER expose password
const SAFE_USER_SELECT = {
  id: true,
  email: true,
  phone: true,
  phoneVerified: true,
  name: true,
  avatar: true,
  role: true,
  status: true,
  country: true,
  currency: true,
  language: true,
  createdAt: true,
  updatedAt: true,
} as const;

// Resolve user session — JWT ONLY, no userId fallback
export async function POST(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return noStoreJson({ error: "احراز هویت نشده" }, { status: 401 });
  }

  const db = await getDbForLib();
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: {
      ...SAFE_USER_SELECT,
      customer: true,
      technician: { include: TECHNICIAN_INCLUDE },
    },
  });

  if (!user) {
    return noStoreJson({ error: "کاربر یافت نشد" }, { status: 404 });
  }

  // Ensure customer record exists (for users created before customer profile was required)
  if (!user.customer && (user.role === "CUSTOMER" || user.role === "TECHNICIAN")) {
    try {
      await db.customer.create({ data: { userId: user.id } });
      // Re-fetch to include the new customer record
      const fresh = await db.user.findUnique({
        where: { id: session.userId },
        select: {
          ...SAFE_USER_SELECT,
          customer: true,
          technician: { include: TECHNICIAN_INCLUDE },
        },
      });
      if (fresh) return noStoreJson({ user: maskSessionFinancialData(fresh) });
    } catch {}
  }

  return noStoreJson({ user: maskSessionFinancialData(user) });
}

// GET also requires JWT
export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return noStoreJson({ error: "احراز هویت نشده" }, { status: 401 });
  }

  const db = await getDbForLib();
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: {
      ...SAFE_USER_SELECT,
      customer: true,
      technician: { include: TECHNICIAN_INCLUDE },
    },
  });

  if (!user) {
    return noStoreJson({ error: "کاربر یافت نشد" }, { status: 404 });
  }

  return noStoreJson({ user: maskSessionFinancialData(user) });
}
