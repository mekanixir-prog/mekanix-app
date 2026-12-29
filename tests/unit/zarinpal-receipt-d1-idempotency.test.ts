// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";

const mockGetD1Binding = vi.hoisted(() => vi.fn());

vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mockGetD1Binding,
}));

const input = {
  orderId: "order-1",
  authority: "authority-1",
  amountIrr: 125_000,
  providerReferenceId: "provider-ref-1",
  verificationEvidenceHash: "sha256:" + "a".repeat(64),
  verifiedAt: new Date("2026-12-26T08:00:00.000Z"),
};

function makeD1(insertChanges: number) {
  const d1 = {
    prepare: (_sql: string) => ({
      bind: (..._values: unknown[]) => ({
        first: async <T>() => ({ id: "receipt-1" }) as T,
        run: async () => ({ meta: { changes: 1 } }),
      }),
    }),
    batch: vi.fn(async () => [
      { meta: { changes: 1 } },
      { meta: { changes: 0 } },
      { meta: { changes: 1 } },
      { meta: { changes: insertChanges } },
      { meta: { changes: 0 } },
      { meta: { changes: 1 } },
      { meta: { changes: 0 } },
      { meta: { changes: 0 } },
      { meta: { changes: 1 } },
      { meta: { changes: 0 } },
    ]),
  };
  return d1;
}

describe("Zarinpal D1 receipt replay result", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports a newly inserted receipt as not already recorded", async () => {
    mockGetD1Binding.mockResolvedValue(makeD1(1));
    const result = await recordZarinpalVerifiedReceiptAtomically({} as never, input);
    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: false });
  });

  it("reports an ON CONFLICT replay as already recorded", async () => {
    mockGetD1Binding.mockResolvedValue(makeD1(0));
    const result = await recordZarinpalVerifiedReceiptAtomically({} as never, input);
    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: true });
  });

  it("fails closed when the D1 adapter does not report insert changes", async () => {
    const d1 = makeD1(1);
    d1.batch.mockResolvedValueOnce([{}, {}, {}, {}] as never);
    mockGetD1Binding.mockResolvedValue(d1);
    await expect(recordZarinpalVerifiedReceiptAtomically({} as never, input))
      .rejects.toThrow("Unable to determine whether the Zarinpal receipt was newly inserted or replayed");
  });
});
