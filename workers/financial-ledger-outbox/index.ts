type Env = {
  APP_BASE_URL?: string;
  DISPATCH_SECRET?: string;
};

type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil: (promise: Promise<unknown>) => void };

function configurationError(env: Env): string | null {
  if (
    typeof env.APP_BASE_URL !== "string" ||
    typeof env.DISPATCH_SECRET !== "string" ||
    env.DISPATCH_SECRET.length < 32
  ) return "FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID";

  try {
    const url = new URL(env.APP_BASE_URL);
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.hostname.endsWith(".invalid") ||
      url.pathname !== "/" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) return "FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID";
  } catch {
    return "FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID";
  }
  return null;
}

function hasDeadLetters(summary: unknown): boolean {
  if (!summary || typeof summary !== "object") return false;
  const value = summary as {
    sourcePostingTasks?: { dead?: unknown };
    ledgerOutbox?: { dead?: unknown };
  };
  return (
    (typeof value.sourcePostingTasks?.dead === "number" && value.sourcePostingTasks.dead > 0) ||
    (typeof value.ledgerOutbox?.dead === "number" && value.ledgerOutbox.dead > 0)
  );
}

async function dispatch(env: Env, now: Date): Promise<void> {
  const configError = configurationError(env);
  if (configError) throw new Error(configError);

  const baseUrl = new URL(env.APP_BASE_URL!).origin;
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

  let summary: unknown;
  try {
    summary = await response.json();
  } catch {
    throw new Error("FINANCIAL_OUTBOX_DISPATCH_INVALID_RESPONSE");
  }
  console.log("[financial-ledger-outbox] completed", {
    at: now.toISOString(),
    summary,
  });
  if (hasDeadLetters(summary)) {
    console.error("[financial-ledger-outbox] dead-letter created", {
      at: now.toISOString(),
      summary,
    });
    throw new Error("FINANCIAL_OUTBOX_DEAD_LETTER_CREATED");
  }
}

const worker = {
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(dispatch(env, new Date(controller.scheduledTime)).catch((error) => {
      const code = error instanceof Error && /^[A-Z0-9_]{1,100}$/.test(error.message)
        ? error.message
        : "FINANCIAL_OUTBOX_WORKER_FAILED";
      console.error("[financial-ledger-outbox] failed", { code });
      throw error instanceof Error ? error : new Error(code);
    }));
  },
  fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      const error = configurationError(env);
      return Response.json({
        ok: true,
        ready: error === null,
        configured: error === null,
        configurationError: error,
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};

export default worker;
