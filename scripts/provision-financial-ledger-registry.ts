import { Prisma } from "@prisma/client";
import { getDbForLib } from "@/lib/db-access";

const REGISTRY_REVISION = {
  event: "ledger-event-v1",
  policy: "policy-neutral-v1",
  account: "ledger-account-chart-v1",
  outbox: "ledger-outbox-v1",
} as const;

const accounts = [
  { code: "PAYMENT_GATEWAY_CLEARING", name: "Zarinpal gateway clearing", normalSide: "DEBIT" },
  { code: "CUSTOMER_RECEIVABLES", name: "Customer invoice receivables", normalSide: "DEBIT" },
  { code: "CUSTOMER_ADVANCE_LIABILITY", name: "Customer advance liability", normalSide: "CREDIT" },
  { code: "INVOICE_GROSS_CONTROL", name: "Invoice gross control", normalSide: "CREDIT" },
  { code: "INVOICE_SETTLEMENT_CLEARING", name: "Gross invoice settlement clearing", normalSide: "CREDIT" },
] as const;

const eventSources = [
  ["INVOICE_ISSUED_GROSS", "Invoice"],
  ["ZARINPAL_INVOICE_RECEIPT", "PaymentReceipt"],
  ["ZARINPAL_CUSTOMER_ADVANCE_RECEIPT", "PaymentReceipt"],
  ["CUSTOMER_ADVANCE_APPLIED", "AdvanceApplication"],
  ["INVOICE_GROSS_SETTLED", "Invoice"],
] as const;

const registry = [
  ...eventSources.flatMap(([eventType, sourceType]) => [
    { kind: "EVENT_TYPE", subjectKey: eventType + ":" + sourceType, revision: REGISTRY_REVISION.event },
    { kind: "POLICY", subjectKey: eventType + ":policy-neutral", revision: REGISTRY_REVISION.policy },
  ]),
  ...accounts.map((account) => ({
    kind: "ACCOUNT",
    subjectKey: account.code,
    revision: REGISTRY_REVISION.account,
  })),
  {
    kind: "OUTBOX_EVENT",
    subjectKey: "LEDGER_JOURNAL_POSTED:v1",
    revision: REGISTRY_REVISION.outbox,
  },
] as const;

/**
 * Creates the minimal policy-neutral chart and registry proofs required by the
 * gross-first invoice lifecycle. Default mode creates SUSPENDED rows only.
 * Activation requires both --activate and an explicit owner-controlled env gate.
 * All account and proof writes are committed atomically; a partial registry
 * activation must never be visible to the posting runtime.
 */
async function main() {
  const activate = process.argv.includes("--activate");
  if (activate && process.env.MEKANIX_FINANCIAL_REGISTRY_APPROVED !== "true") {
    throw new Error("Activation requires MEKANIX_FINANCIAL_REGISTRY_APPROVED=true");
  }

  const db = await getDbForLib();
  const status = activate ? "ACTIVE" : "SUSPENDED";
  const now = new Date();

  const summary = await db.$transaction(async (tx) => {
    for (const account of accounts) {
      const existing = await tx.ledgerAccount.findUnique({ where: { code: account.code } });
      if (existing) {
        if (existing.normalSide !== account.normalSide) {
          throw new Error("Ledger account normal side mismatch: " + account.code);
        }
        if (existing.status === "CLOSED") {
          throw new Error("Closed ledger account cannot be provisioned: " + account.code);
        }
        if (activate && existing.status !== "ACTIVE") {
          await tx.ledgerAccount.update({
            where: { id: existing.id },
            data: { status: "ACTIVE", updatedAt: now },
          });
        }
      } else {
        await tx.ledgerAccount.create({
          data: {
            id: crypto.randomUUID(),
            ...account,
            status,
            createdAt: now,
            updatedAt: now,
          },
        });
      }
    }

    for (const proof of registry) {
      const where = { kind_subjectKey: { kind: proof.kind, subjectKey: proof.subjectKey } };
      const existing = await tx.financialPostingGuardRevision.findUnique({ where });
      if (existing) {
        if (existing.revision !== proof.revision) {
          throw new Error("Registry revision mismatch; explicit migration/review required: " + proof.kind + ":" + proof.subjectKey);
        }
        if (activate && existing.status !== "ACTIVE") {
          await tx.financialPostingGuardRevision.update({
            where: { id: existing.id },
            data: { status: "ACTIVE", updatedAt: now },
          });
        }
      } else {
        await tx.financialPostingGuardRevision.create({
          data: {
            id: crypto.randomUUID(),
            ...proof,
            status,
            updatedAt: now,
          },
        });
      }
    }

    return {
      accounts: accounts.length,
      registryProofs: registry.length,
      status,
      activationRequired: !activate,
      moneyMovement: false,
      allocationsEnabled: false,
      providerCalls: false,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
});
