import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../workers/financial-ledger-outbox/index";

const now = Date.parse("2026-12-29T07:00:00.000Z");
const env = {
  APP_BASE_URL: "https://staging.mekanix.example",
  DISPATCH_SECRET: "test-secret-with-more-than-thirty-two-characters",
};

function schedule(environment = env) {
  const pending: Promise<unknown>[] = [];
  worker.scheduled(
    { scheduledTime: now },
    environment,
    { waitUntil: (promise) => pending.push(promise) },
  );
  return pending[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("financial ledger outbox scheduled Worker", () => {
  it("calls the protected dispatch endpoint and completes on a clean batch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      sourcePostingTasks: { claimed: 2, posted: 2, dead: 0 },
      ledgerOutbox: { claimed: 2, delivered: 2, dead: 0 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    await expect(schedule()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "https://staging.mekanix.example/api/internal/finance/ledger-outbox/dispatch",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer " + env.DISPATCH_SECRET,
        }),
      }),
    );
  });

  it("surfaces newly dead-lettered financial tasks to Worker monitoring", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      sourcePostingTasks: { claimed: 1, posted: 0, dead: 1 },
      ledgerOutbox: { claimed: 0, delivered: 0, dead: 0 },
    }), { status: 200 })));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(schedule()).rejects.toThrow("FINANCIAL_OUTBOX_DEAD_LETTER_CREATED");
    expect(console.error).toHaveBeenCalledWith(
      "[financial-ledger-outbox] dead-letter created",
      expect.any(Object),
    );
  });

  it("surfaces dispatch HTTP failures instead of swallowing scheduled-run errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(schedule()).rejects.toThrow("FINANCIAL_OUTBOX_DISPATCH_HTTP_503");
  });

  it("rejects an application URL containing a path instead of a bare HTTPS origin", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(schedule({
      ...env,
      APP_BASE_URL: "https://staging.mekanix.example/unexpected-path",
    })).rejects.toThrow("FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports invalid or missing configuration without throwing from the health endpoint", async () => {
    const response = worker.fetch(
      new Request("https://worker.example/health"),
      { APP_BASE_URL: "not-a-url", DISPATCH_SECRET: "short" },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      ready: false,
      configured: false,
      configurationError: "FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID",
    });
  });
});
