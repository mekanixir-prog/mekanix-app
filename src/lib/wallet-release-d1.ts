export type D1Result = { meta?: { changes?: number } };
export type D1PreparedStatement = { bind: (...values: unknown[]) => D1PreparedStatement };
export type D1Binding = {
  prepare: (query: string) => D1PreparedStatement;
  batch: (statements: D1PreparedStatement[]) => Promise<D1Result[]>;
};

/**
 * Fail closed for legacy PREPAY escrow.
 *
 * The old release path turns an advance into technician-available funds
 * without proving that the same advance was applied to the final invoice.
 * Keep the D1 adapter callable by existing workers, but do not issue SQL,
 * mutate Wallet/WalletTransaction/WalletLedger, or change historical rows.
 * Re-enable only as part of the reviewed gross-first settlement lifecycle.
 */
export async function releaseWalletTransactionWithD1(
  d1: D1Binding,
  walletId: string,
  transactionId: string,
  now: Date
): Promise<boolean> {
  void d1;
  void walletId;
  void transactionId;
  void now;
  return false;
}
