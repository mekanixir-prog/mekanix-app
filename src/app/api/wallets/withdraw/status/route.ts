import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { getTechnicianFromSession } from "@/lib/auth";
import { isSafeStoredIrrAmount, maskFinancialFields } from "@/lib/money/financial-read-mask";

// Read-only reconciliation lookup. It never creates or mutates a wallet/request.
function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

export async function GET(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  if (session.role !== "TECHNICIAN") {
    return noStoreJson({ error: "فقط مکانیک می‌تواند وضعیت برداشت خود را بررسی کند" }, { status: 403 });
  }

  const key = new URL(req.url).searchParams.get("key")?.trim() ?? "";
  if (key.length < 8 || key.length > 128) {
    return noStoreJson({ error: "شناسه پیگیری محلی نامعتبر است" }, { status: 400 });
  }

  const technician = await getTechnicianFromSession(session);
  if (!technician) return noStoreJson({ error: "پروفایل مکانیک یافت نشد" }, { status: 404 });
  const db = await getDbForLib();
  const wallet = await db.wallet.findUnique({
    where: { technicianId: technician.id },
    select: { id: true, financialUnitStatus: true },
  });
  const [request, ledger] = await Promise.all([
    db.withdrawalRequest.findUnique({
      where: { idempotencyKey: key },
      select: {
        id: true,
        walletId: true,
        code: true,
        amount: true,
        financialUnitStatus: true,
        status: true,
        requestedAt: true,
        processedAt: true,
      },
    }),
    db.walletLedger.findUnique({
      where: { idempotencyKey: `withdrawal:${key}:LEDGER` },
      select: { id: true, walletId: true, type: true, amount: true, balanceBefore: true, balanceAfter: true, referenceType: true, referenceId: true, financialUnitStatus: true },
    }),
  ]);

  if (!request && !ledger) return noStoreJson({ state: "NOT_COMMITTED" });
  if (!wallet) {
    return noStoreJson({
      state: "RECONCILIATION_REQUIRED",
      requestFound: Boolean(request),
      ledgerFound: Boolean(ledger),
    }, { status: 409 });
  }
  if (!request && ledger) {
    return noStoreJson({
      state: "RECONCILIATION_REQUIRED",
      ledgerFound: true,
      requestFound: false,
    }, { status: 409 });
  }
  if (request!.walletId !== wallet.id) {
    return noStoreJson({ state: "KEY_CONFLICT" }, { status: 409 });
  }

  // A WithdrawalRequest row alone is not proof that the wallet debit committed.
  // Verify the matching immutable ledger row before telling the client it succeeded.
  if (!ledger) {
    return noStoreJson({
      state: "RECONCILIATION_REQUIRED",
      withdrawalCode: request!.code,
      ledgerFound: false,
      requestFound: true,
    }, { status: 409 });
  }
  const requestAmount = request!.amount;
  const ledgerAmount = ledger?.amount;
  const financiallyVerified =
    wallet.financialUnitStatus === "VERIFIED_IRR" &&
    request!.financialUnitStatus === "VERIFIED_IRR" &&
    requestAmount !== null && requestAmount !== undefined &&
    isSafeStoredIrrAmount(requestAmount) &&
    Number(requestAmount) > 0 &&
    ledger?.financialUnitStatus === "VERIFIED_IRR" &&
    ledger.walletId === wallet.id &&
    ledger.type === "WITHDRAWAL" &&
    ledger.referenceType === "Withdrawal" &&
    ledgerAmount !== null && ledgerAmount !== undefined &&
    isSafeStoredIrrAmount(ledgerAmount) &&
    Number(ledgerAmount) === -Number(requestAmount) &&
    ledger.balanceBefore !== null && ledger.balanceBefore !== undefined &&
    ledger.balanceAfter !== null && ledger.balanceAfter !== undefined &&
    isSafeStoredIrrAmount(ledger.balanceBefore) &&
    isSafeStoredIrrAmount(ledger.balanceAfter) &&
    Number(ledger.balanceBefore) >= Number(requestAmount) &&
    Number(ledger.balanceAfter) >= 0 &&
    Number.isSafeInteger(Number(ledger.balanceBefore) + Number(ledgerAmount)) &&
    Number(ledger.balanceAfter) === Number(ledger.balanceBefore) + Number(ledgerAmount);
  if (!ledger || !financiallyVerified) {
    return noStoreJson({
      state: "RECONCILIATION_REQUIRED",
      withdrawalCode: request!.code,
      ledgerFound: Boolean(ledger),
      requestFound: true,
      reason: "FINANCIAL_PROVENANCE_UNVERIFIED",
    }, { status: 409 });
  }
  if (ledger.referenceId !== request!.id) {
    return noStoreJson({
      state: "RECONCILIATION_REQUIRED",
      withdrawalCode: request!.code,
      ledgerFound: true,
      requestFound: true,
      reason: "LEDGER_REFERENCE_MISMATCH",
    }, { status: 409 });
  }

  const safeWithdrawal = maskFinancialFields(request!, ["amount"]);
  return noStoreJson({
    state: "COMMITTED",
    withdrawal: {
      id: request!.id,
      code: request!.code,
      amount: safeWithdrawal.amount == null ? null : String(safeWithdrawal.amount),
      financialUnitStatus: safeWithdrawal.financialUnitStatus,
      status: request!.status,
      requestedAt: request!.requestedAt,
      processedAt: request!.processedAt,
    },
  });
}
