type Env = { DB: unknown };
type ScheduledController = { scheduledTime: number };
type ExecutionContext = { waitUntil: (promise: Promise<unknown>) => void };

/**
 * Scheduled escrow release is paused while the only current release source
 * is the legacy PREPAY allocation. Do not scan or mutate historical records:
 * those advances require receipt/invoice reconciliation before settlement.
 */
async function releaseDueTransactions(_env: Env, now: Date): Promise<void> {
  console.info("[wallet-escrow-release] paused", {
    reason: "PREPAY_SETTLEMENT_NOT_IMPLEMENTED",
    at: now.toISOString(),
  });
}

const walletReleaseWorker = {
  scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ) {
    ctx.waitUntil(releaseDueTransactions(env, new Date(controller.scheduledTime)));
  },
  fetch() {
    return new Response("Not Found", { status: 404 });
  },
};

export default walletReleaseWorker;
