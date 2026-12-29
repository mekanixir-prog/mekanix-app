// @vitest-environment node
/**
 * Production Prisma adapter integration coverage.
 * PostgreSQL CI uses an isolated ephemeral database; posted rows are immutable
 * evidence and are intentionally not deleted by this test.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  deriveOutboxEventKeyV2,
  derivePostingKeyV2,
} from "@/lib/finance/posting-envelope-v2";
import { postPostingEnvelopeV2, type PostingEnvelopeV2Guards, type PostingGuardProof } from "@/lib/finance/posting-envelope-v2-service";
import { createPrismaPostingEnvelopeV2Adapter } from "@/lib/finance/posting-envelope-v2-persistence";

const databaseUrl = process.env.DATABASE_URL || "";
const isPostgres = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const prisma = new PrismaClient();

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function makeFixture() {
  const suffix = randomUUID().replace(/-/g, "");
  const sourceEventKey = "test-ledger-source:" + suffix;
  const sourceType = "TestSource";
  const sourceId = "source:" + suffix;
  const sourceVersion = "snapshot:" + suffix + ":v1";
  const eventType = "TEST_LEDGER_POSTING_" + suffix.slice(0, 8);
  const outboxEventType = "TEST_POSTED_" + suffix.slice(0, 8);
  const debitCode = "TEST_DEBIT_" + suffix.slice(0, 20);
  const creditCode = "TEST_CREDIT_" + suffix.slice(0, 20);
  await prisma.ledgerAccount.createMany({
    data: [
      { id: randomUUID(), code: debitCode, name: "Test debit account", normalSide: "DEBIT", status: "ACTIVE" },
      { id: randomUUID(), code: creditCode, name: "Test credit account", normalSide: "CREDIT", status: "ACTIVE" },
    ],
  });
  const envelope = {
    envelopeVersion: 2 as const,
    canonicalSchemaVersion: 2 as const,
    posting: {
      postingKey: derivePostingKeyV2(sourceEventKey),
      sourceEventKey,
      eventType,
      source: { type: sourceType, id: sourceId, versionOrSnapshotId: sourceVersion },
      currency: "IRR" as const,
      financialUnitStatus: "VERIFIED_IRR" as const,
      policy: null,
      reversalOfJournalId: null,
    },
    journal: {
      lines: [
        { lineNumber: 1, accountCode: debitCode, side: "DEBIT" as const, amountIrr: "125000", sourceRecordType: "TestSource", sourceRecordId: sourceId },
        { lineNumber: 2, accountCode: creditCode, side: "CREDIT" as const, amountIrr: "125000", sourceRecordType: "TestSource", sourceRecordId: sourceId },
      ],
    },
    outbox: [
      {
        eventKey: deriveOutboxEventKeyV2(derivePostingKeyV2(sourceEventKey), 0, outboxEventType, 1),
        eventType: outboxEventType,
        eventSchemaVersion: 1,
        aggregateType: "TestSource",
        aggregateId: sourceId,
        payload: { amountIrr: "125000", sourceId },
      },
    ],
  };

  const proofs: PostingGuardProof[] = [
    { kind: "EVENT_TYPE", subjectKey: eventType + ":" + sourceType, revision: "r1" },
    { kind: "POLICY", subjectKey: eventType + ":policy-neutral", revision: "r1" },
    { kind: "SOURCE_SNAPSHOT", subjectKey: sourceType + ":" + sourceId + ":" + sourceVersion + ":" + sourceEventKey, revision: "r1" },
    ...envelope.journal.lines.map((line) => ({
      kind: "ACCOUNT" as const,
      subjectKey: line.accountCode,
      revision: "r1",
    })),
    ...envelope.outbox.map((event) => ({ kind: "OUTBOX_EVENT" as const, subjectKey: event.eventType + ":v" + event.eventSchemaVersion, revision: "r1" })),
  ];
  const uniqueProofs = [...new Map(
    proofs.map((proof) => [proof.kind + ":" + proof.subjectKey, proof] as const),
  ).values()];
  await prisma.financialPostingGuardRevision.createMany({
    data: uniqueProofs.map((proof) => ({
      id: randomUUID(),
      kind: proof.kind,
      subjectKey: proof.subjectKey,
      revision: proof.revision,
      status: "ACTIVE",
      updatedAt: new Date(),
    })),
  });

  const guards: PostingEnvelopeV2Guards = {
    validateEventType: async () => ({ ok: true, proof: proofs[0] }),
    validatePolicy: async () => ({ ok: true, proof: proofs[1] }),
    verifySourceSnapshot: async () => ({ ok: true, proof: proofs[2] }),
    validateAccountCode: async ({ lineOrdinal }) => ({ ok: true, proof: proofs[3 + lineOrdinal] }),
    validateOutboxEvent: async ({ eventOrdinal }) => ({ ok: true, proof: proofs[3 + envelope.journal.lines.length + eventOrdinal] }),
    validateReversalTarget: async ({ reversalOfJournalId }) => ({
      ok: true,
      proof: { kind: "REVERSAL_TARGET", subjectKey: reversalOfJournalId, revision: "r1" },
    }),
  };
  return { envelope, guards, proofs };
}

async function post(fixture: Fixture, envelope = fixture.envelope) {
  return postPostingEnvelopeV2(envelope, {
    guards: fixture.guards,
    adapter: createPrismaPostingEnvelopeV2Adapter(prisma),
  });
}

describe.skipIf(!isPostgres)("production ledger posting adapter on PostgreSQL", () => {
  afterAll(async () => { await prisma.$disconnect(); });

  it("atomically posts the balanced journal and outbox, then replays exact evidence", async () => {
    const fixture = await makeFixture();
    const first = await post(fixture);
    expect(first.ok && first.status).toBe("POSTED");
    if (!first.ok) throw new Error(first.code);

    const row = await prisma.ledgerJournal.findUniqueOrThrow({
      where: { id: first.journalId },
      include: { lines: true, outbox: true },
    });
    expect(row.status).toBe("POSTED");
    expect(row.currency).toBe("IRR");
    expect(row.debitTotalIrr).toBe(BigInt(125000));
    expect(row.creditTotalIrr).toBe(BigInt(125000));
    expect(row.lines).toHaveLength(2);
    expect(row.outbox).toHaveLength(1);
    expect(row.outbox[0].state).toBe("PENDING");

    const replay = await post(fixture);
    expect(replay).toEqual({ ok: true, status: "REPLAYED", journalId: first.journalId });
  });

  it("rejects a same-key posting with changed canonical amount", async () => {
    const fixture = await makeFixture();
    const first = await post(fixture);
    expect(first.ok).toBe(true);
    const changed = structuredClone(fixture.envelope);
    changed.journal.lines[0].amountIrr = "125001";
    changed.journal.lines[1].amountIrr = "125001";
    changed.outbox[0].payload = { amountIrr: "125001", sourceId: fixture.envelope.posting.source.id };
    const conflict = await post(fixture, changed);
    expect(conflict).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
  });

  it("fails closed when any guard revision is stale before persistence", async () => {
    const fixture = await makeFixture();
    const proof = fixture.proofs.find((item) => item.kind === "SOURCE_SNAPSHOT");
    if (!proof) throw new Error("Missing source proof");
    await prisma.financialPostingGuardRevision.update({
      where: { kind_subjectKey: { kind: proof.kind, subjectKey: proof.subjectKey } },
      data: { status: "SUSPENDED", revision: "r2", updatedAt: new Date() },
    });
    const result = await post(fixture);
    expect(result).toEqual({ ok: false, code: "GUARD_PROOF_STALE" });
    expect(await prisma.ledgerJournal.count({ where: { postingKey: fixture.envelope.posting.postingKey } })).toBe(0);
  });

  it("keeps source posting task identity immutable and prohibits deletion", async () => {
    const sourceId = "invoice-task-immutable-" + randomUUID();
    const task = await prisma.financialPostingTask.create({
      data: {
        sourceEventKey: "mekanix:invoice-issued:" + sourceId + ":v1",
        sourceType: "Invoice",
        sourceId,
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: "billing-case-task-immutable",
        invoiceId: sourceId,
        amountIrr: BigInt(125000),
        state: "PENDING",
      },
    });

    await expect(prisma.financialPostingTask.update({
      where: { id: task.id },
      data: { amountIrr: BigInt(125001) },
    })).rejects.toThrow("FINANCIAL_POSTING_TASK_IDENTITY_IMMUTABLE");

    const overflowId = "invoice-task-overflow-" + randomUUID();
    await expect(prisma.financialPostingTask.create({
      data: {
        sourceEventKey: "mekanix:invoice-issued:" + overflowId + ":v1",
        sourceType: "Invoice",
        sourceId: overflowId,
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: "billing-case-task-overflow",
        invoiceId: overflowId,
        amountIrr: BigInt("9007199254740992"),
        state: "PENDING",
      },
    })).rejects.toThrow();

    const invalidLeaseId = "invoice-task-invalid-lease-" + randomUUID();
    await expect(prisma.financialPostingTask.create({
      data: {
        sourceEventKey: "mekanix:invoice-issued:" + invalidLeaseId + ":v1",
        sourceType: "Invoice",
        sourceId: invalidLeaseId,
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: "billing-case-task-invalid-lease",
        invoiceId: invalidLeaseId,
        amountIrr: BigInt(125000),
        state: "LEASED",
      },
    })).rejects.toThrow();

    const invalidPostedId = "invoice-task-invalid-posted-" + randomUUID();
    await expect(prisma.financialPostingTask.create({
      data: {
        sourceEventKey: "mekanix:invoice-issued:" + invalidPostedId + ":v1",
        sourceType: "Invoice",
        sourceId: invalidPostedId,
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: "billing-case-task-invalid-posted",
        invoiceId: invalidPostedId,
        amountIrr: BigInt(125000),
        state: "POSTED",
      },
    })).rejects.toThrow();

    await expect(prisma.financialPostingTask.delete({
      where: { id: task.id },
    })).rejects.toThrow("FINANCIAL_POSTING_TASK_IMMUTABLE");
  });

  it("keeps posted journal lines and outbox identity immutable while allowing delivery-state updates", async () => {
    const fixture = await makeFixture();
    const result = await post(fixture);
    if (!result.ok) throw new Error(result.code);
    const row = await prisma.ledgerJournal.findUniqueOrThrow({
      where: { id: result.journalId },
      include: { lines: true, outbox: true },
    });
    await expect(prisma.ledgerJournalLine.update({
      where: { id: row.lines[0].id },
      data: { amountIrr: BigInt(1) },
    })).rejects.toThrow();
    await expect(prisma.ledgerOutboxEvent.update({
      where: { id: row.outbox[0].id },
      data: { payloadCanonical: "{\"tampered\":true}" },
    })).rejects.toThrow();
    const delivered = await prisma.ledgerOutboxEvent.update({
      where: { id: row.outbox[0].id },
      data: { state: "DELIVERED", deliveredAt: new Date(), attemptCount: 1 },
    });
    expect(delivered.state).toBe("DELIVERED");
  });
});
