import type { Prisma, PrismaClient } from "@prisma/client";
import { isSafeStoredIrrAmount } from "@/lib/money/financial-read-mask";

const MAX_IRR = Number.MAX_SAFE_INTEGER;
const REFUND_LEDGER_KEY = (id: string) => `withdrawal:${id}:REJECT_REFUND`;

export type WithdrawalRefundInput = {
  withdrawalId: string;
  adminId: string;
  adminNotes: string | null;
  at: Date;
  idempotencyKey: string;
};

export type WithdrawalRefundResult = {
  status: "REFUND_PENDING" | "REJECTED" | "RECONCILIATION_NEEDED" | "CONFLICT";
  idempotent?: boolean;
};

type D1Result = { meta?: { changes?: number } };
type D1Statement = {
  bind: (...values: unknown[]) => D1Statement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  run: () => Promise<D1Result>;
};
export type RefundD1Database = {
  prepare: (sql: string) => D1Statement;
  batch: (statements: D1Statement[]) => Promise<D1Result[]>;
};

type WithdrawalSnapshot = {
  id: string;
  walletId: string;
  amount: unknown;
  status: string;
  financialUnitStatus: string;
  idempotencyKey: string | null;
  refundIdempotencyKey: string | null;
};

type WalletSnapshot = {
  id: string;
  balance: unknown;
  financialUnitStatus: string;
};

type LedgerSnapshot = {
  id: string;
  walletId: string;
  type: string;
  amount: unknown;
  balanceBefore: unknown;
  balanceAfter: unknown;
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string | null;
  financialUnitStatus: string;
};

function validAmount(value: unknown): value is number {
  return isSafeStoredIrrAmount(value) && Number(value) > 0;
}

function validWalletBalance(wallet: WalletSnapshot | null): wallet is WalletSnapshot {
  return Boolean(
    wallet &&
    wallet.financialUnitStatus === "VERIFIED_IRR" &&
    isSafeStoredIrrAmount(wallet.balance) &&
    Number(wallet.balance) >= 0,
  );
}

function validDebitLedger(
  withdrawal: WithdrawalSnapshot,
  ledger: LedgerSnapshot | null,
): ledger is LedgerSnapshot {
  const amount = Number(withdrawal.amount);
  return Boolean(
    withdrawal.idempotencyKey &&
    ledger &&
    ledger.walletId === withdrawal.walletId &&
    ledger.financialUnitStatus === "VERIFIED_IRR" &&
    ledger.type === "WITHDRAWAL" &&
    isSafeStoredIrrAmount(ledger.amount) &&
    Number(ledger.amount) === -amount &&
    ledger.referenceType === "Withdrawal" &&
    ledger.referenceId === withdrawal.id &&
    isSafeStoredIrrAmount(ledger.balanceBefore) &&
    isSafeStoredIrrAmount(ledger.balanceAfter) &&
    Number(ledger.balanceBefore) >= amount &&
    Number(ledger.balanceAfter) >= 0 &&
    Number(ledger.balanceAfter) === Number(ledger.balanceBefore) - amount &&
    ledger.idempotencyKey === `withdrawal:${withdrawal.idempotencyKey}:LEDGER`
  );
}

function validRefundLedger(
  withdrawal: WithdrawalSnapshot,
  ledger: LedgerSnapshot | null,
  idempotencyKey: string,
): ledger is LedgerSnapshot {
  const amount = Number(withdrawal.amount);
  return Boolean(
    ledger &&
    ledger.walletId === withdrawal.walletId &&
    ledger.financialUnitStatus === "VERIFIED_IRR" &&
    ledger.type === "REFUND" &&
    isSafeStoredIrrAmount(ledger.amount) &&
    Number(ledger.amount) === amount &&
    ledger.referenceType === "Withdrawal" &&
    ledger.referenceId === withdrawal.id &&
    isSafeStoredIrrAmount(ledger.balanceBefore) &&
    isSafeStoredIrrAmount(ledger.balanceAfter) &&
    Number(ledger.balanceAfter) === Number(ledger.balanceBefore) + amount &&
    ledger.idempotencyKey === REFUND_LEDGER_KEY(withdrawal.id) &&
    withdrawal.refundIdempotencyKey === idempotencyKey
  );
}

function validIdempotencyKey(key: string): boolean {
  return typeof key === "string" && key.trim().length >= 8 && key.trim().length <= 128;
}

async function markPrismaReconciliation(
  tx: Prisma.TransactionClient,
  withdrawalId: string,
  reason: string,
  idempotencyKey?: string,
) {
  await tx.withdrawalRequest.updateMany({
    where: {
      id: withdrawalId,
      status: { in: ["REQUESTED", "APPROVED", "REFUND_PENDING", "REJECTED", "RECONCILIATION_NEEDED"] },
      ...(idempotencyKey ? { refundIdempotencyKey: idempotencyKey } : {}),
    },
    data: { status: "RECONCILIATION_NEEDED", reconciliationReason: reason },
  });
}

async function loadPrismaRefundState(db: PrismaClient, withdrawalId: string) {
  const withdrawal = await db.withdrawalRequest.findUnique({
    where: { id: withdrawalId },
    select: {
      id: true,
      walletId: true,
      amount: true,
      status: true,
      financialUnitStatus: true,
      idempotencyKey: true,
      refundIdempotencyKey: true,
    },
  });
  if (!withdrawal) return null;
  const [wallet, debit, refund] = await Promise.all([
    db.wallet.findUnique({
      where: { id: withdrawal.walletId },
      select: { id: true, balance: true, financialUnitStatus: true },
    }),
    withdrawal.idempotencyKey
      ? db.walletLedger.findUnique({ where: { idempotencyKey: `withdrawal:${withdrawal.idempotencyKey}:LEDGER` } })
      : Promise.resolve(null),
    db.walletLedger.findFirst({
      where: { type: "REFUND", referenceType: "Withdrawal", referenceId: withdrawal.id },
    }),
  ]);
  return { withdrawal, wallet, debit, refund };
}

async function beginPrismaRefund(
  db: PrismaClient,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  try {
    return await db.$transaction(async (tx) => {
      const withdrawal = await tx.withdrawalRequest.findUnique({
        where: { id: input.withdrawalId },
        select: {
          id: true,
          walletId: true,
          amount: true,
          status: true,
          financialUnitStatus: true,
          idempotencyKey: true,
          refundIdempotencyKey: true,
        },
      });
      if (!withdrawal) return { status: "CONFLICT" };
      if (withdrawal.status === "RECONCILIATION_NEEDED") return { status: "RECONCILIATION_NEEDED" };
      if (withdrawal.status === "REFUND_PENDING") {
        return withdrawal.refundIdempotencyKey === input.idempotencyKey
          ? { status: "REFUND_PENDING", idempotent: true }
          : { status: "CONFLICT" };
      }
      if (withdrawal.status === "REJECTED") {
        if (withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };
        const refund = await tx.walletLedger.findFirst({
          where: { type: "REFUND", referenceType: "Withdrawal", referenceId: withdrawal.id },
        });
        return validRefundLedger(withdrawal, refund as LedgerSnapshot | null, input.idempotencyKey)
          ? { status: "REJECTED", idempotent: true }
          : (await markPrismaReconciliation(tx, withdrawal.id, "REJECTED_WITHOUT_MATCHING_REFUND_LEDGER", input.idempotencyKey),
             { status: "RECONCILIATION_NEEDED" });
      }
      if (withdrawal.status !== "REQUESTED" && withdrawal.status !== "APPROVED") return { status: "CONFLICT" };
      if (!validIdempotencyKey(input.idempotencyKey)) return { status: "CONFLICT" };
      if (withdrawal.refundIdempotencyKey && withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };

      const amount = Number(withdrawal.amount);
      const wallet = await tx.wallet.findUnique({
        where: { id: withdrawal.walletId },
        select: { id: true, balance: true, financialUnitStatus: true },
      });
      const debit = withdrawal.idempotencyKey
        ? await tx.walletLedger.findUnique({ where: { idempotencyKey: `withdrawal:${withdrawal.idempotencyKey}:LEDGER` } })
        : null;
      const refund = await tx.walletLedger.findFirst({
        where: { type: "REFUND", referenceType: "Withdrawal", referenceId: withdrawal.id },
      });
      if (
        withdrawal.financialUnitStatus !== "VERIFIED_IRR" ||
        !validAmount(withdrawal.amount) ||
        !validWalletBalance(wallet) ||
        !Number.isSafeInteger(Number(wallet.balance) + amount) ||
        !validDebitLedger(withdrawal, debit as LedgerSnapshot | null) ||
        refund
      ) {
        await markPrismaReconciliation(tx, withdrawal.id, refund ? "REFUND_LEDGER_ALREADY_EXISTS" : "WITHDRAWAL_REFUND_PRECONDITION_FAILED");
        return { status: "RECONCILIATION_NEEDED" };
      }

      const transition = await tx.withdrawalRequest.updateMany({
        where: {
          id: withdrawal.id,
          status: { in: ["REQUESTED", "APPROVED"] },
          financialUnitStatus: "VERIFIED_IRR",
          refundIdempotencyKey: null,
        },
        data: {
          status: "REFUND_PENDING",
          refundIdempotencyKey: input.idempotencyKey,
          refundStartedAt: input.at,
          reviewerId: input.adminId,
          adminNotes: input.adminNotes,
          reconciliationReason: null,
        },
      });
      return transition.count === 1
        ? { status: "REFUND_PENDING" }
        : { status: "CONFLICT" };
    });
  } catch (error) {
    // A duplicate key or concurrent state change is a conflict, not a second refund.
    const state = await loadPrismaRefundState(db, input.withdrawalId).catch(() => null);
    if (state?.withdrawal.status === "REFUND_PENDING" &&
        state.withdrawal.refundIdempotencyKey === input.idempotencyKey) {
      return { status: "REFUND_PENDING", idempotent: true };
    }
    if (state?.withdrawal.status === "REJECTED" &&
        validRefundLedger(state.withdrawal, state.refund as LedgerSnapshot | null, input.idempotencyKey)) {
      return { status: "REJECTED", idempotent: true };
    }
    return { status: "CONFLICT" };
  }
}

async function completePrismaRefund(
  db: PrismaClient,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  try {
    return await db.$transaction(async (tx) => {
      const withdrawal = await tx.withdrawalRequest.findUnique({
        where: { id: input.withdrawalId },
        select: {
          id: true,
          walletId: true,
          amount: true,
          status: true,
          financialUnitStatus: true,
          idempotencyKey: true,
          refundIdempotencyKey: true,
        },
      });
      if (!withdrawal) return { status: "CONFLICT" };
      if (withdrawal.status === "RECONCILIATION_NEEDED") return { status: "RECONCILIATION_NEEDED" };
      if (withdrawal.status === "REJECTED") {
        if (withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };
        const refund = await tx.walletLedger.findFirst({
          where: { type: "REFUND", referenceType: "Withdrawal", referenceId: withdrawal.id },
        });
        return validRefundLedger(withdrawal, refund as LedgerSnapshot | null, input.idempotencyKey)
          ? { status: "REJECTED", idempotent: true }
          : (await markPrismaReconciliation(tx, withdrawal.id, "REJECTED_WITHOUT_MATCHING_REFUND_LEDGER", input.idempotencyKey),
             { status: "RECONCILIATION_NEEDED" });
      }
      if (withdrawal.status !== "REFUND_PENDING" || withdrawal.refundIdempotencyKey !== input.idempotencyKey) {
        return { status: "CONFLICT" };
      }

      const amount = Number(withdrawal.amount);
      const [wallet, debit, existingRefund] = await Promise.all([
        tx.wallet.findUnique({
          where: { id: withdrawal.walletId },
          select: { id: true, balance: true, financialUnitStatus: true },
        }),
        withdrawal.idempotencyKey
          ? tx.walletLedger.findUnique({ where: { idempotencyKey: `withdrawal:${withdrawal.idempotencyKey}:LEDGER` } })
          : Promise.resolve(null),
        tx.walletLedger.findFirst({
          where: { type: "REFUND", referenceType: "Withdrawal", referenceId: withdrawal.id },
        }),
      ]);

      if (existingRefund) {
        await markPrismaReconciliation(tx, withdrawal.id, "REFUND_LEDGER_EXISTS_WHILE_PENDING", input.idempotencyKey);
        return { status: "RECONCILIATION_NEEDED" };
      }
      if (
        withdrawal.financialUnitStatus !== "VERIFIED_IRR" ||
        !validAmount(withdrawal.amount) ||
        !validWalletBalance(wallet) ||
        !Number.isSafeInteger(Number(wallet.balance) + amount) ||
        !validDebitLedger(withdrawal, debit as LedgerSnapshot | null)
      ) {
        await markPrismaReconciliation(tx, withdrawal.id, "WITHDRAWAL_REFUND_PRECONDITION_FAILED", input.idempotencyKey);
        return { status: "RECONCILIATION_NEEDED" };
      }

      const walletUpdate = await tx.wallet.updateMany({
        where: {
          id: withdrawal.walletId,
          financialUnitStatus: "VERIFIED_IRR",
          balance: wallet.balance,
        },
        data: { balance: { increment: withdrawal.amount } },
      });
      if (walletUpdate.count !== 1) {
        await markPrismaReconciliation(tx, withdrawal.id, "WALLET_BALANCE_CHANGED_DURING_REFUND", input.idempotencyKey);
        return { status: "RECONCILIATION_NEEDED" };
      }

      const updatedWallet = await tx.wallet.findUnique({
        where: { id: withdrawal.walletId },
        select: { balance: true, financialUnitStatus: true },
      });
      if (
        !updatedWallet ||
        updatedWallet.financialUnitStatus !== "VERIFIED_IRR" ||
        !isSafeStoredIrrAmount(updatedWallet.balance) ||
        Number(updatedWallet.balance) !== Number(wallet.balance) + amount
      ) {
        await markPrismaReconciliation(tx, withdrawal.id, "WALLET_REFUND_BALANCE_VERIFICATION_FAILED", input.idempotencyKey);
        return { status: "RECONCILIATION_NEEDED" };
      }

      await tx.walletLedger.create({
        data: {
          walletId: withdrawal.walletId,
          type: "REFUND",
          amount: withdrawal.amount,
          balanceBefore: Number(wallet.balance),
          balanceAfter: Number(updatedWallet.balance),
          referenceType: "Withdrawal",
          referenceId: withdrawal.id,
          description: `Refund for rejected withdrawal ${withdrawal.id}`,
          idempotencyKey: REFUND_LEDGER_KEY(withdrawal.id),
          financialUnitStatus: "VERIFIED_IRR",
          createdBy: input.adminId,
        },
      });

      const transition = await tx.withdrawalRequest.updateMany({
        where: {
          id: withdrawal.id,
          status: "REFUND_PENDING",
          refundIdempotencyKey: input.idempotencyKey,
        },
        data: {
          status: "REJECTED",
          reviewerId: input.adminId,
          adminNotes: input.adminNotes,
          processedAt: input.at,
          reconciliationReason: null,
        },
      });
      if (transition.count !== 1) {
        throw new Error("WITHDRAWAL_REFUND_FINAL_STATE_CONFLICT");
      }
      return { status: "REJECTED" };
    });
  } catch {
    const state = await loadPrismaRefundState(db, input.withdrawalId).catch(() => null);
    if (!state) return { status: "CONFLICT" };
    if (state.withdrawal.status === "REJECTED" &&
        validRefundLedger(state.withdrawal, state.refund as LedgerSnapshot | null, input.idempotencyKey)) {
      return { status: "REJECTED", idempotent: true };
    }
    if (state.withdrawal.status === "REFUND_PENDING" &&
        state.withdrawal.refundIdempotencyKey === input.idempotencyKey &&
        !state.refund) {
      return { status: "REFUND_PENDING" };
    }
    if (state.withdrawal.status === "RECONCILIATION_NEEDED") return { status: "RECONCILIATION_NEEDED" };
    await db.withdrawalRequest.updateMany({
      where: { id: input.withdrawalId, status: { in: ["REFUND_PENDING", "REJECTED"] } },
      data: { status: "RECONCILIATION_NEEDED", reconciliationReason: "AMBIGUOUS_REFUND_COMMIT" },
    }).catch(() => undefined);
    return { status: "RECONCILIATION_NEEDED" };
  }
}

export async function processWithdrawalRefundWithPrisma(
  db: PrismaClient,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  if (!validIdempotencyKey(input.idempotencyKey)) return { status: "CONFLICT" };
  const started = await beginPrismaRefund(db, input);
  if (started.status !== "REFUND_PENDING") return started;
  return completePrismaRefund(db, input);
}

type D1Withdrawal = WithdrawalSnapshot;
type D1Wallet = WalletSnapshot;
type D1Ledger = LedgerSnapshot;

async function readD1RefundState(d1: RefundD1Database, withdrawalId: string) {
  const withdrawal = await d1.prepare(`
    SELECT id, walletId, amount, status, financialUnitStatus, idempotencyKey,
           refundIdempotencyKey
    FROM WithdrawalRequest WHERE id = ?
  `).bind(withdrawalId).first<D1Withdrawal>();
  if (!withdrawal) return null;
  const [wallet, debit, refund] = await Promise.all([
    d1.prepare(`SELECT id, balance, financialUnitStatus FROM Wallet WHERE id = ?`)
      .bind(withdrawal.walletId).first<D1Wallet>(),
    withdrawal.idempotencyKey
      ? d1.prepare(`SELECT id, walletId, type, amount, balanceBefore, balanceAfter,
                           referenceType, referenceId, idempotencyKey, financialUnitStatus
                    FROM WalletLedger WHERE idempotencyKey = ?`)
          .bind(`withdrawal:${withdrawal.idempotencyKey}:LEDGER`).first<D1Ledger>()
      : Promise.resolve(null),
    d1.prepare(`SELECT id, walletId, type, amount, balanceBefore, balanceAfter,
                       referenceType, referenceId, idempotencyKey, financialUnitStatus
                FROM WalletLedger
                WHERE type = 'REFUND' AND referenceType = 'Withdrawal' AND referenceId = ?
                LIMIT 1`).bind(withdrawal.id).first<D1Ledger>(),
  ]);
  return { withdrawal, wallet, debit, refund };
}

async function markD1Reconciliation(
  d1: RefundD1Database,
  withdrawalId: string,
  reason: string,
  idempotencyKey?: string,
): Promise<void> {
  await d1.prepare(`
    UPDATE WithdrawalRequest
    SET status = 'RECONCILIATION_NEEDED', reconciliationReason = ?
    WHERE id = ?
      AND status IN ('REQUESTED', 'APPROVED', 'REFUND_PENDING', 'REJECTED', 'RECONCILIATION_NEEDED')
      AND (? IS NULL OR refundIdempotencyKey = ?)
  `).bind(reason, withdrawalId, idempotencyKey ?? null, idempotencyKey ?? null).run?.();
}

async function beginD1Refund(
  d1: RefundD1Database,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  const state = await readD1RefundState(d1, input.withdrawalId);
  if (!state) return { status: "CONFLICT" };
  const { withdrawal, wallet, debit, refund } = state;
  if (withdrawal.status === "RECONCILIATION_NEEDED") return { status: "RECONCILIATION_NEEDED" };
  if (withdrawal.status === "REFUND_PENDING") {
    return withdrawal.refundIdempotencyKey === input.idempotencyKey
      ? { status: "REFUND_PENDING", idempotent: true }
      : { status: "CONFLICT" };
  }
  if (withdrawal.status === "REJECTED") {
    if (withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };
    return validRefundLedger(withdrawal, refund, input.idempotencyKey)
      ? { status: "REJECTED", idempotent: true }
      : (await markD1Reconciliation(d1, withdrawal.id, "REJECTED_WITHOUT_MATCHING_REFUND_LEDGER", input.idempotencyKey),
         { status: "RECONCILIATION_NEEDED" });
  }
  if (withdrawal.status !== "REQUESTED" && withdrawal.status !== "APPROVED") return { status: "CONFLICT" };
  if (withdrawal.refundIdempotencyKey && withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };

  if (
    withdrawal.financialUnitStatus !== "VERIFIED_IRR" ||
    !validAmount(withdrawal.amount) ||
    !validWalletBalance(wallet) ||
    !Number.isSafeInteger(Number(wallet.balance) + Number(withdrawal.amount)) ||
    !validDebitLedger(withdrawal, debit) ||
    refund
  ) {
    await markD1Reconciliation(d1, withdrawal.id, refund ? "REFUND_LEDGER_ALREADY_EXISTS" : "WITHDRAWAL_REFUND_PRECONDITION_FAILED");
    return { status: "RECONCILIATION_NEEDED" };
  }

  const result = await d1.batch([
    d1.prepare(`
      UPDATE WithdrawalRequest
      SET status = 'REFUND_PENDING', refundIdempotencyKey = ?, refundStartedAt = ?,
          reviewerId = ?, adminNotes = ?, reconciliationReason = NULL
      WHERE id = ? AND status IN ('REQUESTED', 'APPROVED')
        AND financialUnitStatus = 'VERIFIED_IRR' AND refundIdempotencyKey IS NULL
    `).bind(input.idempotencyKey, input.at.toISOString(), input.adminId, input.adminNotes, withdrawal.id),
  ]);
  if (result[0]?.meta?.changes === 1) return { status: "REFUND_PENDING" };
  const latest = await readD1RefundState(d1, input.withdrawalId);
  return latest?.withdrawal.status === "REFUND_PENDING" &&
    latest.withdrawal.refundIdempotencyKey === input.idempotencyKey
    ? { status: "REFUND_PENDING", idempotent: true }
    : { status: "CONFLICT" };
}

async function completeD1Refund(
  d1: RefundD1Database,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  const state = await readD1RefundState(d1, input.withdrawalId);
  if (!state) return { status: "CONFLICT" };
  const { withdrawal, wallet, debit, refund } = state;
  if (withdrawal.status === "RECONCILIATION_NEEDED") return { status: "RECONCILIATION_NEEDED" };
  if (withdrawal.status === "REJECTED") {
    if (withdrawal.refundIdempotencyKey !== input.idempotencyKey) return { status: "CONFLICT" };
    return validRefundLedger(withdrawal, refund, input.idempotencyKey)
      ? { status: "REJECTED", idempotent: true }
      : (await markD1Reconciliation(d1, withdrawal.id, "REJECTED_WITHOUT_MATCHING_REFUND_LEDGER", input.idempotencyKey),
         { status: "RECONCILIATION_NEEDED" });
  }
  if (withdrawal.status !== "REFUND_PENDING" || withdrawal.refundIdempotencyKey !== input.idempotencyKey) {
    return { status: "CONFLICT" };
  }
  if (refund) {
    await markD1Reconciliation(d1, withdrawal.id, "REFUND_LEDGER_EXISTS_WHILE_PENDING", input.idempotencyKey);
    return { status: "RECONCILIATION_NEEDED" };
  }
  if (
    withdrawal.financialUnitStatus !== "VERIFIED_IRR" ||
    !validAmount(withdrawal.amount) ||
    !validWalletBalance(wallet) ||
    !Number.isSafeInteger(Number(wallet.balance) + Number(withdrawal.amount)) ||
    !validDebitLedger(withdrawal, debit)
  ) {
    await markD1Reconciliation(d1, withdrawal.id, "WITHDRAWAL_REFUND_PRECONDITION_FAILED", input.idempotencyKey);
    return { status: "RECONCILIATION_NEEDED" };
  }

  const amount = Number(withdrawal.amount);
  const balanceBefore = Number(wallet.balance);
  const balanceAfter = balanceBefore + amount;
  const at = input.at.toISOString();
  const assertOneChange = () =>
    d1.prepare("SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract('not-json', '$') END").bind();

  try {
    const results = await d1.batch([
      d1.prepare(`
        UPDATE Wallet
        SET balance = balance + ?, updatedAt = ?
        WHERE id = ? AND financialUnitStatus = 'VERIFIED_IRR'
          AND balance = ? AND balance = CAST(balance AS INTEGER)
          AND balance >= 0 AND balance <= 9007199254740991 - ?
      `).bind(amount, at, withdrawal.walletId, balanceBefore, amount),
      assertOneChange(),
      d1.prepare(`
        INSERT INTO WalletLedger
          (id, walletId, type, amount, balanceBefore, balanceAfter,
           referenceType, referenceId, description, idempotencyKey,
           createdBy, createdAt, financialUnitStatus)
        SELECT ?, w.id, 'REFUND', wr.amount, w.balance - wr.amount, w.balance,
               'Withdrawal', wr.id, ?, ?, ?, ?, 'VERIFIED_IRR'
        FROM Wallet w
        JOIN WithdrawalRequest wr ON wr.walletId = w.id
        WHERE wr.id = ? AND wr.status = 'REFUND_PENDING'
          AND wr.refundIdempotencyKey = ?
          AND w.balance = ?
          AND NOT EXISTS (
            SELECT 1 FROM WalletLedger existing
            WHERE existing.type = 'REFUND' AND existing.referenceType = 'Withdrawal'
              AND existing.referenceId = wr.id
          )
      `).bind(
        crypto.randomUUID(),
        `Refund for rejected withdrawal ${withdrawal.id}`,
        REFUND_LEDGER_KEY(withdrawal.id),
        input.adminId,
        at,
        withdrawal.id,
        input.idempotencyKey,
        balanceAfter,
      ),
      assertOneChange(),
      d1.prepare(`
        UPDATE WithdrawalRequest
        SET status = 'REJECTED', reviewerId = ?, adminNotes = ?, processedAt = ?,
            reconciliationReason = NULL
        WHERE id = ? AND status = 'REFUND_PENDING' AND refundIdempotencyKey = ?
          AND EXISTS (
            SELECT 1 FROM WalletLedger l
            WHERE l.type = 'REFUND' AND l.referenceType = 'Withdrawal'
              AND l.referenceId = WithdrawalRequest.id
              AND l.idempotencyKey = ?
              AND l.amount = WithdrawalRequest.amount
              AND l.walletId = WithdrawalRequest.walletId
              AND l.financialUnitStatus = 'VERIFIED_IRR'
          )
      `).bind(input.adminId, input.adminNotes, at, withdrawal.id, input.idempotencyKey, REFUND_LEDGER_KEY(withdrawal.id)),
      assertOneChange(),
    ]);
    if ([0, 2, 4].every((index) => results[index]?.meta?.changes === 1)) {
      return { status: "REJECTED" };
    }
  } catch {
    // A lost D1 response is reconciled from durable status + ledger evidence below.
  }

  const latest = await readD1RefundState(d1, input.withdrawalId);
  if (!latest) return { status: "CONFLICT" };
  if (latest.withdrawal.status === "REJECTED" &&
      validRefundLedger(latest.withdrawal, latest.refund, input.idempotencyKey)) {
    return { status: "REJECTED", idempotent: true };
  }
  if (latest.withdrawal.status === "REFUND_PENDING" &&
      latest.withdrawal.refundIdempotencyKey === input.idempotencyKey &&
      !latest.refund) {
    return { status: "REFUND_PENDING" };
  }
  await markD1Reconciliation(d1, withdrawal.id, "AMBIGUOUS_REFUND_COMMIT", input.idempotencyKey);
  return { status: "RECONCILIATION_NEEDED" };
}

export async function processWithdrawalRefundWithD1(
  d1: RefundD1Database,
  input: WithdrawalRefundInput,
): Promise<WithdrawalRefundResult> {
  if (!validIdempotencyKey(input.idempotencyKey)) return { status: "CONFLICT" };
  const started = await beginD1Refund(d1, input);
  if (started.status !== "REFUND_PENDING") return started;
  return completeD1Refund(d1, input);
}
