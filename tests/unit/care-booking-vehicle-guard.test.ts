// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  validateBody: vi.fn(),
  customer: vi.fn(),
  vehicleFind: vi.fn(),
  calculatePrice: vi.fn(),
  createBooking: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  requireAuth: mocks.auth,
  validateBody: mocks.validateBody,
  noStoreJson: (body: unknown, init?: ResponseInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify(body), { ...init, headers });
  },
  noStoreResponse: (response: Response) => {
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
}));
vi.mock("@/lib/auth", () => ({ getCustomerFromSession: mocks.customer }));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: async () => ({
    vehicle: { findUnique: mocks.vehicleFind },
    serviceBooking: { findUnique: vi.fn().mockResolvedValue(null) },
  }),
}));
vi.mock("@/lib/pricing", () => ({ calculatePrice: mocks.calculatePrice }));
vi.mock("@/lib/care-booking-atomic", () => ({
  CareBookingIdempotencyConflict: class CareBookingIdempotencyConflict extends Error {},
  createCareBookingAtomically: mocks.createBooking,
}));

import { POST } from "@/app/api/care/bookings/route";
import { POST as quotePOST } from "@/app/api/care/bookings/quote/route";

const body = {
  vehicleId: "vehicle-1",
  serviceType: "PERIODIC",
  location: "Tehran",
  date: "2026-11-10",
  timeWindow: "10:00-12:00",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ userId: "user-1", role: "CUSTOMER" });
  mocks.validateBody.mockResolvedValue({ ok: true, data: body });
  mocks.customer.mockResolvedValue({ id: "customer-1" });
  mocks.vehicleFind.mockResolvedValue({
    id: "vehicle-1",
    customerId: "customer-1",
    type: "CAR",
    make: "Saipa",
    model: "Shahin",
  });
});

describe("CARE booking vehicle scope", () => {
  it("rejects out-of-scope passenger makes before pricing or booking writes", async () => {
    const response = await POST(new Request("https://mekanix.test/api/care/bookings", {
      method: "POST",
      headers: { "Idempotency-Key": "care-booking-key-01", "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "VEHICLE_OUT_OF_SCOPE" });
    expect(mocks.calculatePrice).not.toHaveBeenCalled();
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("rejects OTHER machinery before pricing or booking writes", async () => {
    mocks.vehicleFind.mockResolvedValueOnce({
      id: "vehicle-1",
      customerId: "customer-1",
      type: "OTHER",
      make: "Caterpillar",
      model: "Unknown",
    });
    const response = await POST(new Request("https://mekanix.test/api/care/bookings", {
      method: "POST",
      headers: { "Idempotency-Key": "care-booking-key-02", "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "VEHICLE_OUT_OF_SCOPE" });
    expect(mocks.calculatePrice).not.toHaveBeenCalled();
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
});


describe("CARE quote vehicle scope", () => {
  it("rejects excluded passenger makes before calculating a quote", async () => {
    const response = await quotePOST(new Request("https://mekanix.test/api/care/bookings/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vehicleId: "vehicle-1", serviceType: "periodic" }),
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "VEHICLE_OUT_OF_SCOPE" });
    expect(mocks.calculatePrice).not.toHaveBeenCalled();
  });

  it("rejects unsupported OTHER machinery before calculating a quote", async () => {
    mocks.vehicleFind.mockResolvedValueOnce({
      id: "vehicle-1",
      customerId: "customer-1",
      type: "OTHER",
      make: "Unknown",
      model: "Unknown",
    });
    const response = await quotePOST(new Request("https://mekanix.test/api/care/bookings/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vehicleId: "vehicle-1", serviceType: "periodic" }),
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "VEHICLE_OUT_OF_SCOPE" });
    expect(mocks.calculatePrice).not.toHaveBeenCalled();
  });
});
