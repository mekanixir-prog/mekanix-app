// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  customer: vi.fn(),
  vehicleFindUnique: vi.fn(),
  bookingFindUnique: vi.fn(),
  createBooking: vi.fn(),
  calculatePrice: vi.fn(),
  readCareJsonRequest: vi.fn(),
  validateBody: vi.fn(),
  requestFingerprint: vi.fn(),
  quoteBody: {
    vehicleId: "vehicle-1",
    serviceType: "periodic",
  },
  bookingBody: {
    vehicleId: "vehicle-1",
    packageId: null,
    serviceType: "periodic",
    expectedPricingVersion: "rate-card-1",
    location: "Tehran",
    lat: 35.7,
    lng: 51.4,
    date: null,
    timeWindow: null,
    currentMileage: null,
  },
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.auth,
  noStoreResponse: (response: Response) => response,
  noStoreJson: (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  }),
  validateBody: mocks.validateBody,
}));

vi.mock("@/lib/care-record-validation", () => ({
  CareRecordValidationError: class CareRecordValidationError extends Error {},
  readCareJsonRequest: mocks.readCareJsonRequest,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    vehicle: { findUnique: mocks.vehicleFindUnique },
    serviceBooking: { findUnique: mocks.bookingFindUnique },
  })),
}));

vi.mock("@/lib/auth", () => ({
  getCustomerFromSession: mocks.customer,
}));

vi.mock("@/lib/pricing", () => ({
  calculatePrice: mocks.calculatePrice,
}));

vi.mock("@/lib/vehicle-scope", () => ({
  isVehicleInSupportedScope: vi.fn(() => true),
}));

vi.mock("@/lib/idempotency", () => ({
  requestFingerprint: mocks.requestFingerprint,
}));

vi.mock("@/lib/schemas", () => ({
  careBookingSchema: {},
}));

vi.mock("@/lib/care-booking-atomic", () => ({
  CareBookingIdempotencyConflict: class CareBookingIdempotencyConflict extends Error {},
  CareBookingVehicleError: class CareBookingVehicleError extends Error {},
  createCareBookingAtomically: mocks.createBooking,
}));

vi.mock("@/lib/lite-response", () => ({
  wantsLite: () => false,
  liteResponse: (value: unknown) => value,
}));

vi.mock("@/lib/money/financial-read-mask", () => ({
  maskFinancialFields: (value: unknown) => value,
}));

import { POST as quoteCareBooking } from "@/app/api/care/bookings/quote/route";
import { POST as createCareBooking } from "@/app/api/care/bookings/route";

const session = { userId: "customer-user-1", role: "CUSTOMER" };
const vehicle = { id: "vehicle-1", customerId: "customer-1", type: "CAR", make: "TOYOTA" };
const pricing = {
  labor: 18_000_000,
  parts: 0,
  travel: 5_000_000,
  inspection: 6_000_000,
  emergency: 0,
  discount: 0,
  subtotal: 29_000_000,
  taxRate: 0,
  taxTotal: 0,
  total: 29_000_000,
  currency: "IRR",
  pricingVersion: "rate-card-1",
  breakdown: { includedDistanceKm: 10 },
};

function request(body: unknown, idempotencyKey?: string) {
  return new Request("https://mekanix.test/api/care/bookings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  Object.values(mocks).forEach((value) => {
    if (typeof value === "function" && "mockReset" in value) value.mockReset();
  });
  mocks.auth.mockResolvedValue(session);
  mocks.customer.mockResolvedValue({ id: "customer-1" });
  mocks.vehicleFindUnique.mockResolvedValue(vehicle);
  mocks.bookingFindUnique.mockResolvedValue(null);
  mocks.createBooking.mockResolvedValue({ id: "booking-1", pricing });
  mocks.calculatePrice.mockResolvedValue(pricing);
  mocks.readCareJsonRequest.mockResolvedValue(mocks.quoteBody);
  mocks.validateBody.mockResolvedValue({ ok: true, data: mocks.bookingBody });
  mocks.requestFingerprint.mockResolvedValue("care-booking-fingerprint");
});

describe("CARE quote and booking use the same canonical rate-card amount", () => {
  it("returns and persists the same zero-tax IRR total and rate-card version", async () => {
    const quoteResponse = await quoteCareBooking(request(mocks.quoteBody));
    const quotePayload = await quoteResponse.json();

    const bookingResponse = await createCareBooking(
      request(mocks.bookingBody, "care-booking-parity-0001"),
    );
    const bookingPayload = await bookingResponse.json();

    const expectedInput = {
      vehicleType: "CAR",
      serviceCode: "periodic",
      laborHours: 0,
      partsCost: 0,
      travelDistanceKm: 0,
      isEmergency: false,
    };

    expect(quoteResponse.status).toBe(200);
    expect(bookingResponse.status).toBe(200);
    expect(quotePayload.pricing).toMatchObject({
      total: 29_000_000,
      taxRate: 0,
      taxTotal: 0,
      currency: "IRR",
      pricingVersion: "rate-card-1",
    });
    expect(mocks.calculatePrice).toHaveBeenNthCalledWith(1, expectedInput);
    expect(mocks.calculatePrice).toHaveBeenNthCalledWith(2, expectedInput);
    expect(mocks.createBooking).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ pricing }),
    );
    expect(bookingPayload.pricing).toEqual(pricing);
    expect(bookingPayload.pricing.total).toBe(quotePayload.pricing.total);
    expect(bookingPayload.pricing.pricingVersion).toBe(quotePayload.pricing.pricingVersion);
  });
});
