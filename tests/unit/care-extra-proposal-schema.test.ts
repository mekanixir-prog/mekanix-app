import { describe, expect, it } from "vitest";
import { extraProposalSchema } from "@/lib/schemas/care";

describe("extraProposalSchema — Rial-only contract", () => {
  const valid = {
    proposedItem: "تعویض شلنگ هیدرولیک",
    partPrice: 1_200_000,
    quantity: 2,
    laborPrice: 800_000,
    partType: "ALTERNATIVE",
    finding: {
      category: "hydraulic",
      title: "نشتی شلنگ",
      severity: "INFO",
    },
  };

  it("accepts integer IRR amounts and the route-supported proposal enums", () => {
    expect(extraProposalSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    { partPrice: 1.5 },
    { laborPrice: 0.1 },
    { partPrice: Number.MAX_SAFE_INTEGER + 1 },
    { laborPrice: Number.MAX_SAFE_INTEGER + 1 },
    { quantity: 101 },
    { partType: "USED" },
    { finding: { category: "hydraulic", title: "نشتی", severity: "NOTICE" } },
  ])("rejects values outside the route's canonical contract: %o", (override) => {
    expect(extraProposalSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });
});
