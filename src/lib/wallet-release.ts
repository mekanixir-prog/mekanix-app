import type { PrismaClient } from "@prisma/client";
import { releaseWalletTransactionWithD1 } from "./wallet-release-d1";
export { releaseWalletTransactionWithD1 } from "./wallet-release-d1";

/**
 * Legacy PREPAY rows were allocated to technician pending balances before
 * invoice settlement. They must not become withdrawable until a verified
 * receipt, customer-advance liability, invoice application, and gross-first
 * settlement flow replaces that legacy allocation.
 *
 * This is an intentional no-op, not a transient failure: callers must leave
 * historical rows and wallet aggregates untouched for reconciliation.
 */
export async function releaseWalletTransactionWithPrisma(
  db: PrismaClient,
  walletId: string,
  transactionId: string,
  now: Date
): Promise<boolean> {
  void db;
  void walletId;
  void transactionId;
  void now;
  return false;
}

/**
 * All current release entry points are paused consistently. The scheduled
 * Worker calls the D1 adapter directly, while the app fallback calls here.
 */
export async function releaseWalletTransaction(
  db: PrismaClient,
  walletId: string,
  transactionId: string,
  now: Date
): Promise<boolean> {
  void db;
  void walletId;
  void transactionId;
  void now;
  return false;
}
