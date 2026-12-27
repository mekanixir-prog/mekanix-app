import { beforeEach, describe, expect, it, vi } from "vitest";
const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({ platformSetting: { findUnique } })),
}));
import { DEFAULT_PRICING_RATE_CARD, getPricingRateCard, normalizeVehicleAssetClass, validatePricingRateCard } from "@/lib/pricing-rate-card";
describe("MEKANIX editable rate card", () => {
  beforeEach(() => findUnique.mockReset());
  const editable = () => {
    const { schemaVersion, version, currency, displayCurrency, effectiveAt, updatedAt, updatedBy, ...rest } = DEFAULT_PRICING_RATE_CARD;
    return rest;
  };
  it("has separate integer IRR schedules for passenger and heavy assets", () => {
    expect(DEFAULT_PRICING_RATE_CARD.fees.passenger.visitBaseIrr).toBe(5_000_000);
    expect(DEFAULT_PRICING_RATE_CARD.fees.heavy.visitBaseIrr).toBe(20_000_000);
    expect(normalizeVehicleAssetClass("CAR")).toBe("passenger");
    expect(normalizeVehicleAssetClass("EXCAVATOR")).toBe("heavy");
  });
  it("accepts the complete baseline", () => { expect(validatePricingRateCard(editable()).emergencySurchargeBps).toBe(3000); });
  it("rejects an explicitly non-IRR unit instead of relabeling its amounts", () => {
    expect(() => validatePricingRateCard({ ...editable(), currency: "TOMAN" })).toThrow();
    expect(() => validatePricingRateCard({ ...editable(), displayCurrency: "TOMAN" })).toThrow();
  });
  it("fails closed when a persisted rate card is missing explicit IRR metadata", async () => {
    findUnique.mockResolvedValue({
      value: JSON.stringify({ current: { ...DEFAULT_PRICING_RATE_CARD, currency: "TOMAN" }, history: [] }),
    });
    await expect(getPricingRateCard()).rejects.toThrow(/IRR/);
  });
  it("fails closed on a legacy schema v1 record until the admin view is saved as v2", async () => {
    findUnique.mockResolvedValue({ value: JSON.stringify({ current: { ...DEFAULT_PRICING_RATE_CARD, schemaVersion: 1 }, history: [] }) });
    await expect(getPricingRateCard()).rejects.toThrow(/نرخ‌نامه قدیمی/);
  });
  it("rejects fractional and negative IRR values", () => {
    expect(() => validatePricingRateCard({ ...editable(), fees: { ...editable().fees, passenger: { ...editable().fees.passenger, visitBaseIrr: 1.5 } } })).toThrow();
    expect(() => validatePricingRateCard({ ...editable(), fees: { ...editable().fees, heavy: { ...editable().fees.heavy, perKmIrr: -1 } } })).toThrow();
  });
  it("rejects duplicated commercial-policy fields from the tariff rate card", () => {
    expect(() => validatePricingRateCard({ ...editable(), tax: { enabled: false, rateBps: 0 } })).toThrow(/CommercialPolicy/);
    expect(() => validatePricingRateCard({ ...editable(), vip: { enabled: false } })).toThrow(/CommercialPolicy/);
  });
});
