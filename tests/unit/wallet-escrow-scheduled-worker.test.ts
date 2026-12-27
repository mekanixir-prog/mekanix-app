// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import worker from "../../workers/wallet-release/index";

describe("scheduled wallet escrow worker safety gate", () => {
  it("does not scan, release, or advance a cursor while prepayment settlement is unimplemented", async () => {
    const prepare = vi.fn(() => {
      throw new Error("scheduled worker must not query or mutate D1 while paused");
    });
    const env = { DB: { prepare } };
    let scheduledWork: Promise<unknown> | undefined;
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    worker.scheduled(
      { scheduledTime: Date.parse("2026-12-13T10:00:00.000Z") },
      env as any,
      { waitUntil: (promise) => { scheduledWork = promise; } } as any
    );
    await scheduledWork;

    expect(prepare).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("[wallet-escrow-release] paused", expect.objectContaining({
      reason: "PREPAY_SETTLEMENT_NOT_IMPLEMENTED",
    }));
    info.mockRestore();
  });

  it("does not expose a public HTTP endpoint", async () => {
    const response = worker.fetch();
    expect(response.status).toBe(404);
  });
});
