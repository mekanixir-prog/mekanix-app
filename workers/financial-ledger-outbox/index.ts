type Env = {
  APP_BASE_URL: string;
  DISPATCH_SECRET: string;
};

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil: (promise: Promise<unknown>) => void };

async function dispatch(env: Env, now: Date): Promise<void> {
  if (
    typeof env.APP_BASE_URL !== "string" ||
    !/^https:\/\//.test(env.APP_BASE_URL) ||
    new URL(env.APP_BASE_URL).hostname.endsWith(".invalid") ||
    typeof env.DISPATCH_SECRET !== "string" ||
    env.DISPATCH_SECRET.length < 32
  ) {
    throw new Error("FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID");
  }

  const baseUrl = env.APP_BASE_URL.replace(/\/$/, "");
  const response = await fetch(baseUrl + "/api/internal/finance/ledger-outbox/dispatch", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + env.DISPATCH_SECRET,
    },
    body: JSON.stringify({ limit: 25, scheduledAt: now.toISOString() }),
  });
  if (!response.ok) {
    throw new Error("FINANCIAL_OUTBOX_DISPATCH_HTTP_" + response.status);
  }
  const summary = await response.json();
  console.log("[financial-ledger-outbox] completed", {
    at: now.toISOString(),
    summary,
  });
}

const worker = {
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(dispatch(env, new Date(controller.scheduledTime)).catch((error) => {
      const code = error instanceof Error && /^[A-Z0-9_]{1,100}$/.test(error.message)
        ? error.message
        : "FINANCIAL_OUTBOX_WORKER_FAILED";
      console.error("[financial-ledger-outbox] failed", { code });
    }));
  },
  fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        configured: Boolean(
          env.APP_BASE_URL &&
          !new URL(env.APP_BASE_URL).hostname.endsWith(".invalid") &&
          env.DISPATCH_SECRET &&
          env.DISPATCH_SECRET.length >= 32
        ),
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};

export default worker;
