import type { PrismaClient } from "@prisma/client";
import { requestFingerprint } from "@/lib/idempotency";
import { getInvoiceAmountDueSnapshot } from "@/lib/finance/invoice-amount-due";
import {
  deriveOutboxEventKeyV2,
  derivePostingKeyV2,
  type PostingEnvelopeV2,
} from "@/lib/finance/posting-envelope-v2";
import {
  postPostingEnvelopeV2,
  type PostingEnvelopeV2Adapter,
  type PostingEnvelopeV2Guards,
  type PostingGuardProof,
  type PostingEnvelopeV2ServiceResult,
} from "@/lib/finance/posting-envelope-v2-service";
import { createProductionPostingEnvelopeV2Adapter } from "@/lib/finance/posting-envelope-v2-persistence";

const MAX_SAFE_IRR = BigInt(Number.MAX_SAFE_INTEGER);
const POLICY_NEUTRAL_REVISION = "policy-neutral-v1";
const EVENT_REGISTRY_REVISION = "ledger-event-v1";
const OUTBOX_REGISTRY_REVISION = "ledger-outbox-v1";
const ACCOUNT_CHART_REVISION = "ledger-account-chart-v1";

export const MEKANIX_LEDGER_ACCOUNTS = {
  PAYMENT_GATEWAY_CLEARING: { normalSide: "DEBIT" as const },
  CUSTOMER_RECEIVABLES: { normalSide: "DEBIT" as const },
  CUSTOMER_ADVANCE_LIABILITY: { normalSide: "CREDIT" as const },
  INVOICE_GROSS_CONTROL: { normalSide: "CREDIT" as const },
  INVOICE_SETTLEMENT_CLEARING: { normalSide: "CREDIT" as const },
};

const EVENT_SOURCE_ALLOWLIST: Record<string, string> = {
  INVOICE_ISSUED_GROSS: "Invoice",
  ZARINPAL_INVOICE_RECEIPT: "PaymentReceipt",
  ZARINPAL_CUSTOMER_ADVANCE_RECEIPT: "PaymentReceipt",
  CUSTOMER_ADVANCE_APPLIED: "AdvanceApplication",
  INVOICE_GROSS_SETTLED: "Invoice",
};

const OUTBOX_EVENT_ALLOWLIST = new Set(["LEDGER_JOURNAL_POSTED"]);

type SourceSnapshot = {
  eventType: keyof typeof EVENT_SOURCE_ALLOWLIST;
  sourceType: "Invoice" | "PaymentReceipt" | "AdvanceApplication";
  sourceId: string;
  sourceEventKey: string;
  versionOrSnapshotId: string;
  billingCaseId: string;
  invoiceId: string | null;
  customerId: string;
  amountIrr: string;
  debitAccountCode: keyof typeof MEKANIX_LEDGER_ACCOUNTS;
  creditAccountCode: keyof typeof MEKANIX_LEDGER_ACCOUNTS;
  sourceRecordType: string;
  accountingEffect: string;
};

function positiveSafeIrr(value: unknown): string | null {
  try {
    const parsed = typeof value === "bigint" ? value : BigInt(String(value));
    if (parsed <= BigInt(0) || parsed > MAX_SAFE_IRR) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function nonNegativeSafeIrr(value: unknown): string | null {
  try {
    const parsed = typeof value === "bigint" ? value : BigInt(String(value));
    if (parsed < BigInt(0) || parsed > MAX_SAFE_IRR) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function invoiceFinancialSnapshot(invoice: any): {
  totalIrr: string;
  components: Record<string, string>;
  snapshot: Record<string, unknown>;
} | null {
  const billingCase = invoice?.billingCase;
  if (
    !invoice ||
    !billingCase ||
    invoice.currency !== "IRR" ||
    invoice.financialUnitStatus !== "VERIFIED_IRR" ||
    typeof invoice.id !== "string" ||
    typeof invoice.jobId !== "string" ||
    typeof invoice.code !== "string" ||
    invoice.code.length === 0 ||
    typeof invoice.pricingVersion !== "string" ||
    invoice.pricingVersion.length === 0 ||
    (invoice.commercialPolicyVersion == null && invoice.commercialPolicySnapshot != null) ||
    (invoice.commercialPolicyVersion != null && (
      !Number.isSafeInteger(Number(invoice.commercialPolicyVersion)) ||
      Number(invoice.commercialPolicyVersion) < 1 ||
      typeof invoice.commercialPolicySnapshot !== "string"
    )) ||
    !invoice.billingCase ||
    invoice.billingCase.invoiceId !== invoice.id ||
    invoice.billingCase.jobId !== invoice.jobId
  ) return null;

  const componentValues = {
    laborTotal: nonNegativeSafeIrr(invoice.laborTotal),
    partsTotal: nonNegativeSafeIrr(invoice.partsTotal),
    travelFee: nonNegativeSafeIrr(invoice.travelFee),
    inspectionFee: nonNegativeSafeIrr(invoice.inspectionFee),
    emergencyFee: nonNegativeSafeIrr(invoice.emergencyFee),
    subtotal: nonNegativeSafeIrr(invoice.subtotal),
    taxTotal: nonNegativeSafeIrr(invoice.taxTotal),
    discount: nonNegativeSafeIrr(invoice.discount),
    total: positiveSafeIrr(invoice.total),
  };
  if (Object.values(componentValues).some((value) => value === null)) return null;

  const labor = BigInt(componentValues.laborTotal!);
  const parts = BigInt(componentValues.partsTotal!);
  const travel = BigInt(componentValues.travelFee!);
  const inspection = BigInt(componentValues.inspectionFee!);
  const emergency = BigInt(componentValues.emergencyFee!);
  const subtotal = BigInt(componentValues.subtotal!);
  const tax = BigInt(componentValues.taxTotal!);
  const discount = BigInt(componentValues.discount!);
  const total = BigInt(componentValues.total!);

  if (
    labor + parts + travel + inspection + emergency !== subtotal ||
    subtotal + tax - discount !== total ||
    total > MAX_SAFE_IRR
  ) return null;

  const policySnapshot = typeof invoice.commercialPolicySnapshot === "string"
    ? invoice.commercialPolicySnapshot
    : null;
  return {
    totalIrr: total.toString(),
    components: Object.fromEntries(
      Object.entries(componentValues).map(([key, value]) => [key, value!]),
    ),
    snapshot: {
      invoiceId: invoice.id,
      invoiceCode: invoice.code,
      jobId: invoice.jobId,
      billingCaseId: billingCase.id,
      customerId: billingCase.customerId,
      currency: invoice.currency,
      financialUnitStatus: invoice.financialUnitStatus,
      ...componentValues,
      taxRate: String(invoice.taxRate),
      pricingVersion: invoice.pricingVersion,
      commercialPolicyVersion: invoice.commercialPolicyVersion ?? null,
      commercialPolicySnapshot: policySnapshot,
      createdAt: invoice.createdAt instanceof Date ? invoice.createdAt.toISOString() : String(invoice.createdAt),
    },
  };
}

function isVerifiedReceipt(receipt: any): boolean {
  return Boolean(
    receipt &&
    receipt.provider === "ZARINPAL" &&
    receipt.currency === "IRR" &&
    receipt.financialUnitStatus === "VERIFIED_IRR" &&
    positiveSafeIrr(receipt.amountIrr) &&
    typeof receipt.providerReceiptId === "string" &&
    receipt.providerReceiptId.trim() &&
    receipt.sourceEventKey === "zarinpal:" + receipt.providerReceiptId &&
    typeof receipt.verificationEvidenceHash === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(receipt.verificationEvidenceHash) &&
    receipt.verifiedAt instanceof Date &&
    !Number.isNaN(receipt.verifiedAt.getTime())
  );
}

async function ensureGuardRevision(
  db: PrismaClient,
  proof: PostingGuardProof,
): Promise<boolean> {
  const where = { kind_subjectKey: { kind: proof.kind, subjectKey: proof.subjectKey } };
  const existing = await db.financialPostingGuardRevision.findUnique({ where });
  if (existing) {
    // A revision is immutable evidence of an explicit registry decision.
    // Runtime posting may never update, create or reactivate a registry row.
    return existing.status === "ACTIVE" && existing.revision === proof.revision;
  }

  // Per-source snapshot proofs are created only after the trusted source
  // builder has re-read and validated the immutable business evidence.
  // All event, policy, account and outbox registry proofs must be provisioned
  // out-of-band by the reviewed finance registry process.
  if (proof.kind !== "SOURCE_SNAPSHOT") return false;
  try {
    await db.financialPostingGuardRevision.create({
      data: {
        kind: proof.kind,
        subjectKey: proof.subjectKey,
        revision: proof.revision,
        status: "ACTIVE",
      },
    });
    return true;
  } catch {
    const raced = await db.financialPostingGuardRevision.findUnique({ where });
    return Boolean(raced && raced.status === "ACTIVE" && raced.revision === proof.revision);
  }
}

function makeProof(kind: PostingGuardProof["kind"], subjectKey: string, revision: string): PostingGuardProof {
  return { kind, subjectKey, revision };
}

function createGuards(
  db: PrismaClient,
  source: SourceSnapshot,
  envelope: PostingEnvelopeV2,
): PostingEnvelopeV2Guards {
  const sourceSubject = [
    source.sourceType,
    source.sourceId,
    source.versionOrSnapshotId,
    source.sourceEventKey,
  ].join(":");
  const policySubject = source.eventType + ":policy-neutral";

  const guards: PostingEnvelopeV2Guards = {
    validateEventType: async ({ eventType, sourceType }) => {
      if (EVENT_SOURCE_ALLOWLIST[eventType] !== sourceType || eventType !== source.eventType) {
        return { ok: false, code: "EVENT_TYPE_NOT_ALLOWED" };
      }
      const proof = makeProof("EVENT_TYPE", eventType + ":" + sourceType, EVENT_REGISTRY_REVISION);
      return await ensureGuardRevision(db, proof)
        ? { ok: true, proof }
        : { ok: false, code: "EVENT_TYPE_NOT_ALLOWED" };
    },
    validatePolicy: async ({ eventType, policy }) => {
      if (eventType !== source.eventType || policy !== null) {
        return { ok: false, code: "POLICY_NOT_ACTIVE" };
      }
      const proof = makeProof("POLICY", policySubject, POLICY_NEUTRAL_REVISION);
      return await ensureGuardRevision(db, proof)
        ? { ok: true, proof }
        : { ok: false, code: "POLICY_NOT_ACTIVE" };
    },
    verifySourceSnapshot: async ({ sourceType, sourceId, versionOrSnapshotId, sourceEventKey }) => {
      if (
        sourceType !== source.sourceType ||
        sourceId !== source.sourceId ||
        versionOrSnapshotId !== source.versionOrSnapshotId ||
        sourceEventKey !== source.sourceEventKey
      ) {
        return { ok: false, code: "SOURCE_SNAPSHOT_MISMATCH" };
      }
      const proof = makeProof("SOURCE_SNAPSHOT", sourceSubject, source.versionOrSnapshotId);
      return await ensureGuardRevision(db, proof)
        ? { ok: true, proof }
        : { ok: false, code: "SOURCE_SNAPSHOT_MISMATCH" };
    },
    validateAccountCode: async ({ accountCode, line, lineOrdinal }) => {
      const expectedCode = lineOrdinal === 0 ? source.debitAccountCode : source.creditAccountCode;
      const expectedSide = lineOrdinal === 0 ? "DEBIT" : "CREDIT";
      if (accountCode !== expectedCode || line.side !== expectedSide || line.lineNumber !== lineOrdinal + 1) {
        return { ok: false, code: "ACCOUNT_NOT_ALLOWED" };
      }
      const account = await db.ledgerAccount.findUnique({ where: { code: accountCode } });
      const expectedNormalSide = MEKANIX_LEDGER_ACCOUNTS[accountCode as keyof typeof MEKANIX_LEDGER_ACCOUNTS]?.normalSide;
      if (!account || account.status !== "ACTIVE" || account.normalSide !== expectedNormalSide) {
        return { ok: false, code: "ACCOUNT_NOT_ALLOWED" };
      }
      const subjectKey = accountCode;
      const proof = makeProof("ACCOUNT", subjectKey, ACCOUNT_CHART_REVISION);
      return await ensureGuardRevision(db, proof)
        ? { ok: true, proof }
        : { ok: false, code: "ACCOUNT_NOT_ALLOWED" };
    },
    validateOutboxEvent: async ({ event, eventOrdinal }) => {
      if (
        eventOrdinal !== 0 ||
        !OUTBOX_EVENT_ALLOWLIST.has(event.eventType) ||
        event.eventSchemaVersion !== 1 ||
        event.aggregateType !== "BillingCase" ||
        event.aggregateId !== source.billingCaseId ||
        event.eventKey !== deriveOutboxEventKeyV2(
          envelope.posting.postingKey,
          eventOrdinal,
          event.eventType,
          event.eventSchemaVersion,
        )
      ) {
        return { ok: false, code: "OUTBOX_EVENT_NOT_ALLOWED" };
      }
      const proof = makeProof("OUTBOX_EVENT", event.eventType + ":v" + event.eventSchemaVersion, OUTBOX_REGISTRY_REVISION);
      return await ensureGuardRevision(db, proof)
        ? { ok: true, proof }
        : { ok: false, code: "OUTBOX_EVENT_NOT_ALLOWED" };
    },
    validateReversalTarget: async () => ({ ok: false, code: "REVERSAL_TARGET_INVALID" }),
  };
  return guards;
}

async function makeEnvelope(
  db: PrismaClient,
  source: Omit<SourceSnapshot, "versionOrSnapshotId"> & { snapshot: Record<string, unknown> },
): Promise<{ envelope: PostingEnvelopeV2; guards: PostingEnvelopeV2Guards }> {
  const versionOrSnapshotId = await requestFingerprint(source.snapshot);
  const sourceSnapshot: SourceSnapshot = { ...source, versionOrSnapshotId };
  const sourceEventKey = sourceSnapshot.sourceEventKey;
  const postingKey = derivePostingKeyV2(sourceEventKey);
  const amountIrr = sourceSnapshot.amountIrr;
  const envelope: PostingEnvelopeV2 = {
    envelopeVersion: 2,
    canonicalSchemaVersion: 2,
    posting: {
      postingKey,
      sourceEventKey,
      eventType: sourceSnapshot.eventType,
      source: {
        type: sourceSnapshot.sourceType,
        id: sourceSnapshot.sourceId,
        versionOrSnapshotId,
      },
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      policy: null,
      reversalOfJournalId: null,
    },
    journal: {
      lines: [
        {
          lineNumber: 1,
          accountCode: sourceSnapshot.debitAccountCode,
          side: "DEBIT",
          amountIrr,
          sourceRecordType: sourceSnapshot.sourceRecordType,
          sourceRecordId: sourceSnapshot.sourceId,
        },
        {
          lineNumber: 2,
          accountCode: sourceSnapshot.creditAccountCode,
          side: "CREDIT",
          amountIrr,
          sourceRecordType: sourceSnapshot.sourceRecordType,
          sourceRecordId: sourceSnapshot.sourceId,
        },
      ],
    },
    outbox: [
      {
        eventKey: deriveOutboxEventKeyV2(postingKey, 0, "LEDGER_JOURNAL_POSTED", 1),
        eventType: "LEDGER_JOURNAL_POSTED",
        eventSchemaVersion: 1,
        aggregateType: "BillingCase",
        aggregateId: sourceSnapshot.billingCaseId,
        payload: {
          sourceType: sourceSnapshot.sourceType,
          sourceId: sourceSnapshot.sourceId,
          sourceEventKey,
          billingCaseId: sourceSnapshot.billingCaseId,
          invoiceId: sourceSnapshot.invoiceId,
          amountIrr,
          currency: "IRR",
          accountingEffect: sourceSnapshot.accountingEffect,
        },
      },
    ],
  };
  return { envelope, guards: createGuards(db, sourceSnapshot, envelope) };
}

async function loadInvoiceFinancialSource(db: PrismaClient, invoiceId: string) {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    include: { billingCase: true },
  });
  const billingCase = invoice?.billingCase;
  const financial = invoiceFinancialSnapshot(invoice);
  if (!invoice || !billingCase || !financial || !["SENT", "APPROVED", "OVERDUE", "PAID"].includes(invoice.status)) return null;
  return { invoice, billingCase, financial };
}

async function buildInvoiceIssuedSource(db: PrismaClient, invoiceId: string) {
  const loaded = await loadInvoiceFinancialSource(db, invoiceId);
  if (!loaded) return null;
  const { invoice, billingCase, financial } = loaded;
  const snapshot = {
    kind: "INVOICE_ISSUED_GROSS",
    ...financial.snapshot,
    accountingBoundary: "CUSTOMER_RECEIVABLES_TO_INVOICE_GROSS_CONTROL",
  };
  return {
    eventType: "INVOICE_ISSUED_GROSS" as const,
    sourceType: "Invoice" as const,
    sourceId: invoice.id,
    sourceEventKey: "mekanix:invoice-issued:" + invoice.id + ":v1",
    billingCaseId: billingCase.id,
    invoiceId: invoice.id,
    customerId: billingCase.customerId,
    amountIrr: financial.totalIrr,
    debitAccountCode: "CUSTOMER_RECEIVABLES" as const,
    creditAccountCode: "INVOICE_GROSS_CONTROL" as const,
    sourceRecordType: "Invoice",
    accountingEffect: "GROSS_INVOICE_RECEIVABLE_RECOGNIZED",
    snapshot,
  };
}

async function buildInvoiceGrossSettlementSource(db: PrismaClient, invoiceId: string) {
  const loaded = await loadInvoiceFinancialSource(db, invoiceId);
  if (!loaded) return null;
  const { invoice, billingCase, financial } = loaded;
  const dueSnapshot = await getInvoiceAmountDueSnapshot(db, invoice.id);
  if (
    dueSnapshot.invoiceId !== invoice.id ||
    dueSnapshot.billingCaseId !== billingCase.id ||
    dueSnapshot.customerId !== billingCase.customerId ||
    dueSnapshot.grossAmountIrr !== Number(financial.totalIrr)
  ) return null;

  const issuanceKey = "mekanix:invoice-issued:" + invoice.id + ":v1";
  const issuance = await db.ledgerJournal.findUnique({
    where: { sourceEventKey: issuanceKey },
    select: { id: true, status: true, eventType: true, sourceId: true, debitTotalIrr: true, creditTotalIrr: true, currency: true },
  });
  if (
    !issuance ||
    issuance.status !== "POSTED" ||
    issuance.eventType !== "INVOICE_ISSUED_GROSS" ||
    issuance.sourceId !== invoice.id ||
    issuance.currency !== "IRR" ||
    positiveSafeIrr(issuance.debitTotalIrr) !== financial.totalIrr ||
    positiveSafeIrr(issuance.creditTotalIrr) !== financial.totalIrr
  ) return null;
  if (dueSnapshot.amountDueIrr !== 0) return null;

  const snapshot = {
    kind: "INVOICE_GROSS_SETTLED",
    ...financial.snapshot,
    invoiceIssuanceJournalId: issuance.id,
    verifiedInvoicePaymentsAppliedIrr: dueSnapshot.verifiedInvoicePaymentsAppliedIrr,
    advanceApplicationsAppliedIrr: dueSnapshot.advanceApplicationsAppliedIrr,
    amountDueIrr: dueSnapshot.amountDueIrr,
    unappliedAdvanceIrr: dueSnapshot.unappliedAdvanceIrr,
    accountingBoundary: "INVOICE_GROSS_CONTROL_TO_INVOICE_SETTLEMENT_CLEARING",
  };
  return {
    eventType: "INVOICE_GROSS_SETTLED" as const,
    sourceType: "Invoice" as const,
    sourceId: invoice.id,
    sourceEventKey: "mekanix:invoice-gross-settled:" + invoice.id + ":v1",
    billingCaseId: billingCase.id,
    invoiceId: invoice.id,
    customerId: billingCase.customerId,
    amountIrr: financial.totalIrr,
    debitAccountCode: "INVOICE_GROSS_CONTROL" as const,
    creditAccountCode: "INVOICE_SETTLEMENT_CLEARING" as const,
    sourceRecordType: "Invoice",
    accountingEffect: "FULL_GROSS_INVOICE_MOVED_TO_SETTLEMENT_CLEARING",
    snapshot,
  };
}

async function hasPostedJournal(
  db: PrismaClient,
  sourceEventKey: string,
  expectedEventType: string,
  expectedSourceId: string,
  expectedAmountIrr?: string,
): Promise<boolean> {
  const journal = await db.ledgerJournal.findUnique({
    where: { sourceEventKey },
    select: { id: true, status: true, eventType: true, sourceId: true, debitTotalIrr: true, creditTotalIrr: true, currency: true },
  });
  if (
    !journal ||
    journal.status !== "POSTED" ||
    journal.eventType !== expectedEventType ||
    journal.sourceId !== expectedSourceId ||
    journal.currency !== "IRR"
  ) return false;
  return expectedAmountIrr === undefined || (
    positiveSafeIrr(journal.debitTotalIrr) === expectedAmountIrr &&
    positiveSafeIrr(journal.creditTotalIrr) === expectedAmountIrr
  );
}

async function buildReceiptSource(db: PrismaClient, receiptId: string) {
  const receipt = await db.paymentReceipt.findUnique({
    where: { id: receiptId },
    include: {
      paymentAttempt: true,
      customerAdvance: true,
      invoiceApplications: true,
      billingCase: { include: { customer: { select: { userId: true } } } },
    },
  });
  if (!receipt || !isVerifiedReceipt(receipt)) return null;
  const attempt = receipt.paymentAttempt;
  if (
    !attempt ||
    attempt.status !== "VERIFIED" ||
    attempt.provider !== "ZARINPAL" ||
    typeof attempt.orderId !== "string" ||
    !attempt.orderId.trim() ||
    attempt.payerUserId !== receipt.billingCase?.customer?.userId ||
    attempt.purpose !== receipt.purpose ||
    attempt.billingCaseId !== receipt.billingCaseId ||
    attempt.invoiceId !== receipt.invoiceId ||
    attempt.providerReferenceId !== receipt.providerReceiptId ||
    attempt.currency !== "IRR" ||
    attempt.financialUnitStatus !== "VERIFIED_IRR" ||
    positiveSafeIrr(attempt.amountIrr) !== positiveSafeIrr(receipt.amountIrr) ||
    attempt.verificationEvidenceHash !== receipt.verificationEvidenceHash ||
    !(attempt.verifiedAt instanceof Date) ||
    Number.isNaN(attempt.verifiedAt.getTime()) ||
    attempt.verifiedAt.getTime() !== receipt.verifiedAt.getTime() ||
    !receipt.billingCase ||
    receipt.billingCase.customerId !== receipt.customerId
  ) return null;

  const amountIrr = positiveSafeIrr(receipt.amountIrr);
  if (!amountIrr) return null;

  if (receipt.purpose === "INVOICE_PAYMENT") {
    const application = receipt.invoiceApplications?.[0];
    if (
      !receipt.invoiceId ||
      receipt.billingCase.invoiceId !== receipt.invoiceId ||
      receipt.invoiceApplications?.length !== 1 ||
      !application ||
      application.invoiceId !== receipt.invoiceId ||
      application.receiptId !== receipt.id ||
      positiveSafeIrr(application.amountIrr) !== amountIrr
    ) return null;

    const invoiceSource = await db.invoice.findUnique({
      where: { id: receipt.invoiceId },
      select: { total: true },
    });
    const invoiceGrossIrr = positiveSafeIrr(invoiceSource?.total);
    if (!invoiceGrossIrr || !await hasPostedJournal(
      db,
      "mekanix:invoice-issued:" + receipt.invoiceId + ":v1",
      "INVOICE_ISSUED_GROSS",
      receipt.invoiceId,
      invoiceGrossIrr,
    )) return null;

    const snapshot = {
      kind: "ZARINPAL_INVOICE_RECEIPT",
      receiptId: receipt.id,
      provider: receipt.provider,
      providerReceiptId: receipt.providerReceiptId,
      sourceEventKey: receipt.sourceEventKey,
      amountIrr,
      currency: receipt.currency,
      verificationEvidenceHash: receipt.verificationEvidenceHash,
      verifiedAt: receipt.verifiedAt.toISOString(),
      customerId: receipt.customerId,
      billingCaseId: receipt.billingCaseId,
      invoiceId: receipt.invoiceId,
      invoicePaymentApplicationId: application.id,
      paymentAttemptId: attempt.id,
    };
    return {
      eventType: "ZARINPAL_INVOICE_RECEIPT" as const,
      sourceType: "PaymentReceipt" as const,
      sourceId: receipt.id,
      sourceEventKey: "mekanix:verified-receipt:" + receipt.id + ":v1",
      billingCaseId: receipt.billingCaseId,
      invoiceId: receipt.invoiceId,
      customerId: receipt.customerId,
      amountIrr,
      debitAccountCode: "PAYMENT_GATEWAY_CLEARING" as const,
      creditAccountCode: "CUSTOMER_RECEIVABLES" as const,
      sourceRecordType: "PaymentReceipt",
      accountingEffect: "INVOICE_RECEIVABLE_REDUCED_BY_VERIFIED_PAYMENT",
      snapshot,
    };
  }

  if (receipt.purpose === "CUSTOMER_ADVANCE") {
    const advance = receipt.customerAdvance;
    if (
      receipt.invoiceId !== null ||
      !advance ||
      advance.receiptId !== receipt.id ||
      advance.billingCaseId !== receipt.billingCaseId ||
      advance.customerId !== receipt.customerId
    ) return null;

    const snapshot = {
      kind: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
      receiptId: receipt.id,
      provider: receipt.provider,
      providerReceiptId: receipt.providerReceiptId,
      sourceEventKey: receipt.sourceEventKey,
      amountIrr,
      currency: receipt.currency,
      verificationEvidenceHash: receipt.verificationEvidenceHash,
      verifiedAt: receipt.verifiedAt.toISOString(),
      customerId: receipt.customerId,
      billingCaseId: receipt.billingCaseId,
      customerAdvanceId: advance.id,
      paymentAttemptId: attempt.id,
    };
    return {
      eventType: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT" as const,
      sourceType: "PaymentReceipt" as const,
      sourceId: receipt.id,
      sourceEventKey: "mekanix:verified-receipt:" + receipt.id + ":v1",
      billingCaseId: receipt.billingCaseId,
      invoiceId: null,
      customerId: receipt.customerId,
      amountIrr,
      debitAccountCode: "PAYMENT_GATEWAY_CLEARING" as const,
      creditAccountCode: "CUSTOMER_ADVANCE_LIABILITY" as const,
      sourceRecordType: "PaymentReceipt",
      accountingEffect: "CUSTOMER_ADVANCE_LIABILITY_CREDIT" as const,
      snapshot,
    };
  }
  return null;
}

async function buildAdvanceApplicationSource(db: PrismaClient, applicationId: string) {
  const application = await db.advanceApplication.findUnique({
    where: { id: applicationId },
    include: {
      advance: {
        include: { receipt: true, applications: true, refunds: true },
      },
      invoice: { include: { billingCase: true } },
    },
  });
  if (!application) return null;
  const advance = application.advance;
  const invoice = application.invoice;
  if (!advance || !invoice) return null;
  const billingCase = invoice.billingCase;
  if (!billingCase) return null;
  const receipt = advance.receipt;
  const amountIrr = positiveSafeIrr(application.amountIrr);
  const receiptAmountIrr = positiveSafeIrr(receipt?.amountIrr);
  if (!amountIrr || !receiptAmountIrr || !receipt || !isVerifiedReceipt(receipt)) return null;
  if (
    receipt.purpose !== "CUSTOMER_ADVANCE" ||
    receipt.invoiceId !== null ||
    advance.receiptId !== receipt.id ||
    advance.billingCaseId !== billingCase.id ||
    advance.customerId !== billingCase.customerId ||
    receipt.billingCaseId !== billingCase.id ||
    receipt.customerId !== billingCase.customerId ||
    billingCase.invoiceId !== invoice.id ||
    application.invoiceId !== invoice.id ||
    application.advanceId !== advance.id ||
    (advance.applications ?? []).some((row: any) => row.invoiceId !== invoice.id)
  ) return null;

  let totalApplications = BigInt(0);
  for (const row of advance.applications ?? []) {
    const value = positiveSafeIrr(row.amountIrr);
    if (!value) return null;
    totalApplications += BigInt(value);
  }
  let totalRefunds = BigInt(0);
  for (const refund of advance.refunds ?? []) {
    const value = positiveSafeIrr(refund.amountIrr);
    if (!value) return null;
    totalRefunds += BigInt(value);
  }
  if (totalApplications + totalRefunds > BigInt(receiptAmountIrr)) return null;

  // Re-run the canonical amount-due projection before producing the ledger
  // event. It confirms the immutable application belongs to this invoice and
  // does not push aggregate consumption above the invoice's gross IRR amount.
  const dueSnapshot = await getInvoiceAmountDueSnapshot(db, invoice.id);
  if (
    dueSnapshot.billingCaseId !== billingCase.id ||
    dueSnapshot.customerId !== billingCase.customerId ||
    dueSnapshot.advanceApplicationsAppliedIrr < Number(amountIrr)
  ) return null;

  if (!await hasPostedJournal(
    db,
    "mekanix:verified-receipt:" + receipt.id + ":v1",
    "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
    receipt.id,
    receiptAmountIrr,
  )) return null;

  const snapshot = {
    kind: "CUSTOMER_ADVANCE_APPLIED",
    advanceApplicationId: application.id,
    advanceId: advance.id,
    receiptId: receipt.id,
    invoiceId: invoice.id,
    billingCaseId: billingCase.id,
    customerId: billingCase.customerId,
    amountIrr,
    receiptAmountIrr,
    receiptVerificationEvidenceHash: receipt.verificationEvidenceHash,
    receiptProviderReferenceId: receipt.providerReceiptId,
    applicationIdempotencyKey: application.idempotencyKey,
    createdAt: application.createdAt.toISOString(),
  };
  return {
    eventType: "CUSTOMER_ADVANCE_APPLIED" as const,
    sourceType: "AdvanceApplication" as const,
    sourceId: application.id,
    sourceEventKey: "mekanix:advance-application:" + application.id + ":v1",
    billingCaseId: billingCase.id,
    invoiceId: invoice.id,
    customerId: billingCase.customerId,
    amountIrr,
    debitAccountCode: "CUSTOMER_ADVANCE_LIABILITY" as const,
    creditAccountCode: "CUSTOMER_RECEIVABLES" as const,
    sourceRecordType: "AdvanceApplication",
    accountingEffect: "INVOICE_RECEIVABLE_REDUCED_BY_SAME_CASE_ADVANCE",
    snapshot,
  };
}

async function postSource(
  db: PrismaClient,
  source:
    | Awaited<ReturnType<typeof buildReceiptSource>>
    | Awaited<ReturnType<typeof buildAdvanceApplicationSource>>
    | Awaited<ReturnType<typeof buildInvoiceIssuedSource>>
    | Awaited<ReturnType<typeof buildInvoiceGrossSettlementSource>>,
  adapter?: PostingEnvelopeV2Adapter,
): Promise<PostingEnvelopeV2ServiceResult> {
  if (!source) return { ok: false, code: "SOURCE_SNAPSHOT_MISMATCH" };
  const { envelope, guards } = await makeEnvelope(db, source);
  const resolvedAdapter = adapter ?? await createProductionPostingEnvelopeV2Adapter(db);
  return postPostingEnvelopeV2(envelope, { guards, adapter: resolvedAdapter });
}

/**
 * Posts only the verified receipt leg. Invoice-payment receipts reduce
 * customer receivables; customer advances credit the customer-liability
 * account. Gross invoice value reaches settlement clearing only after the
 * receivable is fully covered. No allocation is generated here.
 */
export async function postVerifiedZarinpalReceiptToLedger(
  db: PrismaClient,
  receiptId: string,
  adapter?: PostingEnvelopeV2Adapter,
): Promise<PostingEnvelopeV2ServiceResult> {
  return postSource(db, await buildReceiptSource(db, receiptId), adapter);
}

/**
 * Moves only the applied portion of a same-BillingCase customer advance from
 * customer-advance liability into customer receivables. A separate one-time
 * gross-settlement event later moves the complete invoice total into settlement
 * clearing. Any unapplied remainder stays a customer liability.
 */
export async function postCustomerAdvanceApplicationToLedger(
  db: PrismaClient,
  applicationId: string,
  adapter?: PostingEnvelopeV2Adapter,
): Promise<PostingEnvelopeV2ServiceResult> {
  return postSource(db, await buildAdvanceApplicationSource(db, applicationId), adapter);
}


/**
 * Recognizes the immutable invoice gross once at issuance:
 * debit customer receivables / credit invoice gross control.
 */
export async function postInvoiceIssuedToLedger(
  db: PrismaClient,
  invoiceId: string,
  adapter?: PostingEnvelopeV2Adapter,
): Promise<PostingEnvelopeV2ServiceResult> {
  return postSource(db, await buildInvoiceIssuedSource(db, invoiceId), adapter);
}

export type InvoiceGrossSettlementResult =
  | { ok: true; status: "NOT_READY" }
  | { ok: true; status: "POSTED" | "REPLAYED"; journalId: string }
  | { ok: false; code: string };

async function areInvoiceSourceJournalsPosted(db: PrismaClient, invoiceId: string): Promise<boolean> {
  const paymentApplications = await db.invoicePaymentApplication.findMany({
    where: { invoiceId },
    select: { receiptId: true, receipt: { select: { amountIrr: true } } },
  });
  for (const application of paymentApplications) {
    const receiptAmountIrr = positiveSafeIrr(application.receipt?.amountIrr);
    if (
      !receiptAmountIrr ||
      !await hasPostedJournal(
        db,
        "mekanix:verified-receipt:" + application.receiptId + ":v1",
        "ZARINPAL_INVOICE_RECEIPT",
        application.receiptId,
        receiptAmountIrr,
      )
    ) return false;
  }

  const advanceApplications = await db.advanceApplication.findMany({
    where: { invoiceId },
    select: {
      id: true,
      amountIrr: true,
      advance: { select: { receiptId: true, receipt: { select: { amountIrr: true } } } },
    },
  });
  for (const application of advanceApplications) {
    const advanceReceiptId = application.advance?.receiptId;
    const advanceReceiptAmountIrr = positiveSafeIrr(application.advance?.receipt?.amountIrr);
    const applicationAmountIrr = positiveSafeIrr(application.amountIrr);
    if (
      !advanceReceiptId ||
      !advanceReceiptAmountIrr ||
      !applicationAmountIrr ||
      !await hasPostedJournal(
        db,
        "mekanix:verified-receipt:" + advanceReceiptId + ":v1",
        "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
        advanceReceiptId,
        advanceReceiptAmountIrr,
      ) ||
      !await hasPostedJournal(
        db,
        "mekanix:advance-application:" + application.id + ":v1",
        "CUSTOMER_ADVANCE_APPLIED",
        application.id,
        applicationAmountIrr,
      )
    ) return false;
  }
  return true;
}

/**
 * Moves the full invoice gross into settlement clearing exactly once, and only
 * after verified invoice payments plus same-case advance applications fully
 * discharge the invoice receivable. Unapplied advance remains a liability.
 */
export async function postInvoiceGrossSettlementToLedger(
  db: PrismaClient,
  invoiceId: string,
  adapter?: PostingEnvelopeV2Adapter,
): Promise<InvoiceGrossSettlementResult> {
  const loaded = await loadInvoiceFinancialSource(db, invoiceId);
  if (!loaded) return { ok: false, code: "INVOICE_FINANCIAL_SNAPSHOT_INVALID" };
  const dueSnapshot = await getInvoiceAmountDueSnapshot(db, invoiceId);
  if (
    dueSnapshot.invoiceId !== invoiceId ||
    dueSnapshot.billingCaseId !== loaded.billingCase.id ||
    dueSnapshot.customerId !== loaded.billingCase.customerId ||
    dueSnapshot.grossAmountIrr !== Number(loaded.financial.totalIrr)
  ) return { ok: false, code: "INVOICE_FINANCIAL_SNAPSHOT_INVALID" };
  if (dueSnapshot.amountDueIrr !== 0) return { ok: true, status: "NOT_READY" };
  const issuance = await db.ledgerJournal.findUnique({
    where: { sourceEventKey: "mekanix:invoice-issued:" + invoiceId + ":v1" },
    select: { id: true, status: true, eventType: true, sourceId: true, debitTotalIrr: true, creditTotalIrr: true, currency: true },
  });
  if (
    !issuance ||
    issuance.status !== "POSTED" ||
    issuance.eventType !== "INVOICE_ISSUED_GROSS" ||
    issuance.sourceId !== invoiceId ||
    issuance.currency !== "IRR" ||
    positiveSafeIrr(issuance.debitTotalIrr) !== loaded.financial.totalIrr ||
    positiveSafeIrr(issuance.creditTotalIrr) !== loaded.financial.totalIrr
  ) {
    return { ok: false, code: "INVOICE_ISSUANCE_POSTING_PENDING" };
  }
  if (!await areInvoiceSourceJournalsPosted(db, invoiceId)) {
    return { ok: false, code: "INVOICE_SOURCE_POSTINGS_PENDING" };
  }
  const source = await buildInvoiceGrossSettlementSource(db, invoiceId);
  if (!source) return { ok: false, code: "INVOICE_FINANCIAL_SNAPSHOT_INVALID" };
  const result = await postSource(db, source, adapter);
  if (!result.ok) return { ok: false, code: result.code };
  return {
    ok: true,
    status: result.status === "REPLAYED" ? "REPLAYED" : "POSTED",
    journalId: result.journalId,
  };
}
