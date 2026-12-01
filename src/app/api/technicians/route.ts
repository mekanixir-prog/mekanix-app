import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { requireRole } from "@/lib/auth";
import { maskFinancialFields } from "@/lib/money/financial-read-mask";
import { rateLimitAsync, getClientId, RATE_LIMITS } from "@/lib/rate-limit";

const techInclude = {
  specialties: true,
  certifications: true,
  serviceAreas: true,
} as const;

// Public-facing technician fields — never expose password or sensitive PII.
// SEC-22 fix (Agent 1 coordinator, FIX-SEC-22): `phone` removed from the
// PUBLIC list. The detail route (/api/technicians/[id]) already omitted phone
// (M-03); the list route must match — a public, unauthenticated listing must
// not leak technician phone numbers. Customers contact technicians through the
// platform (chat / job dispatch), never via direct phone.
const PUBLIC_USER_FIELDS = {
  name: true,
  avatar: true,
} as const;

// GET /api/technicians — public listing (no auth required).
// Selects only safe fields (no password, no sensitive data).
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const clientId = getClientId(req);
  const limited = await rateLimitAsync(
    `technician-discovery:${clientId}`,
    RATE_LIMITS.API_DEFAULT.max,
    RATE_LIMITS.API_DEFAULT.windowMs,
  );
  if (limited.unavailable) {
    return noStoreJson(
      { error: "سرویس جست‌وجوی تعمیرکاران موقتاً در دسترس نیست" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  if (!limited.success) {
    return noStoreJson(
      { error: "تعداد درخواست‌های جست‌وجو بیش از حد مجاز است" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limited.resetMs / 1000)) } },
    );
  }

  const url = new URL(req.url);
  const lat = url.searchParams.get("lat");
  const lng = url.searchParams.get("lng");
  const category = url.searchParams.get("category");

  const where: any = {
    availableNow: true,
    verified: true,
    status: "ONLINE",
    user: { is: { status: "ACTIVE", role: "TECHNICIAN" } },
  };
  if (category) where.specialties = { some: { category } };

  // Validate request coordinates and calculate distance server-side. Exact
  // technician coordinates and service-area pins are never sent to the client.
  let customerPoint: { lat: number; lng: number } | null = null;
  if (lat !== null || lng !== null) {
    const parsedLat = lat === null ? NaN : Number(lat);
    const parsedLng = lng === null ? NaN : Number(lng);
    if (
      !Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90 ||
      !Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180
    ) {
      return noStoreJson({ error: "موقعیت جغرافیایی نامعتبر است" }, { status: 400 });
    }
    customerPoint = { lat: parsedLat, lng: parsedLng };
  }

  const techs = await (await getDbForLib()).technician.findMany({
    where,
    include: {
      user: { select: PUBLIC_USER_FIELDS },
      ...techInclude,
    },
  });

  const calculateDistance = (tech: { lat: number | null; lng: number | null }): number | null => {
    if (!customerPoint || tech.lat === null || tech.lng === null) return null;
    const R = 6371;
    const dLat = ((customerPoint.lat - tech.lat) * Math.PI) / 180;
    const dLng = ((customerPoint.lng - tech.lng) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((customerPoint.lat * Math.PI) / 180) *
        Math.cos((tech.lat * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.sqrt(a)) * 10) / 10;
  };

  const safeTechs = techs
    .map((tech) => ({ tech, distanceKm: calculateDistance(tech) }))
    .sort((a, b) => {
      if (a.distanceKm === null && b.distanceKm === null) return 0;
      if (a.distanceKm === null) return 1;
      if (b.distanceKm === null) return -1;
      return a.distanceKm - b.distanceKm;
    })
    .map(({ tech, distanceKm }) => {
      const { lat: _lat, lng: _lng, heading: _heading, userId: _userId, serviceAreas, user, ...safeTech } = tech;
      const masked = maskFinancialFields({
        ...safeTech,
        user: { name: user.name, avatar: user.avatar },
        lat: null,
        lng: null,
        serviceAreas: serviceAreas.map(({ name, radiusKm }) => ({ name, radiusKm })),
        distanceKm,
      }, ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"]);
      const { financialUnitStatus: _financialUnitStatus, ...publicTech } = masked;
      return publicTech;
    });

  return noStoreJson(safeTechs);
}

// POST: create technician profile — ADMIN ONLY
export async function POST(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  const forbidden = requireRole(session, "ADMIN");
  if (forbidden) return forbidden;

  const body = await req.json();
  const { userId, specialties = [], certifications = [], serviceAreas = [], ...rest } = body;

  // Strip forbidden fields
  const ALLOWED_TECH_FIELDS = ["bio", "experienceYears", "hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy", "availableNow", "responseMins", "lat", "lng", "heading"];
  const safeData: Record<string, any> = {};
  for (const k of ALLOWED_TECH_FIELDS) {
    if (k in rest) safeData[k] = rest[k];
  }

  const db = await getDbForLib();
  const tech = await db.technician.create({
    data: {
      userId,
      ...safeData,
      specialties: { create: specialties },
      certifications: { create: certifications },
      serviceAreas: { create: serviceAreas },
    },
    include: {
      user: { select: PUBLIC_USER_FIELDS },
      ...techInclude,
    },
  });
  return noStoreJson(maskFinancialFields(tech, ["hourlyRate", "travelFeeBase", "inspectionFee", "inspectionFeeHeavy"]));
}
