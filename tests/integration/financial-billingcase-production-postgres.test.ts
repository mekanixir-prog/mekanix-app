// @vitest-environment node
/**
 * PostgreSQL integration tests against the real generated Prisma schema and
 * the production BillingCase advance, reservation and receipt services.
 * All rows are test-owned and removed after each test.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  getD1Binding: vi.fn(async () => null),
  requestFingerprint: vi.fn(async (value: unknown) => {
    const encoded = JSON.stringify(value);
    let hash = 0;
    for (let i = 0; i < encoded.length; i += 1) hash = (Math.imul(hash, 31) + encoded.charCodeAt(i)) | 0;
    return "sha256:" + Math.abs(hash).toString(16).padStart(64, "0").slice(-64);
  }),
}));
vi.mock("@/lib/idempotency", () => mocks);

import { applyAvailableCustomerAdvancesToInvoice } from "@/lib/finance/advance-application-service";
import { reserveZarinpalInvoicePaymentAttempt, InvoicePaymentReservationError } from "@/lib/finance/payment-attempt-reservation";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";

const databaseUrl = process.env.DATABASE_URL || "";
const isPostgres = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const prisma = new PrismaClient();
const runId = randomUUID().replace(/-/g, "");
const owned = {
  customerUser: "fence-customer-user:" + runId,
  technicianUser: "fence-tech-user:" + runId,
  customer: "fence-customer:" + runId,
  technician: "fence-technician:" + runId,
  vehicle: "fence-vehicle:" + runId,
  request: "fence-request:" + runId,
  job: "fence-job:" + runId,
  invoice: "fence-invoice:" + runId,
  billingCase: "fence-case:" + runId,
};

async function seedInvoice(totalIrr = 100_000) {
  await prisma.user.create({ data: { id: owned.customerUser, name: "Financial fence test customer", role: "CUSTOMER" } });
  await prisma.user.create({ data: { id: owned.technicianUser, name: "Financial fence test technician", role: "TECHNICIAN" } });
  await prisma.customer.create({ data: { id: owned.customer, userId: owned.customerUser } });
  await prisma.technician.create({ data: { id: owned.technician, userId: owned.technicianUser } });
  await prisma.vehicle.create({
    data: { id: owned.vehicle, customerId: owned.customer, type: "CAR", make: "Test", model: "Fixture", year: 2026 },
  });
  await prisma.serviceRequest.create({
    data: {
      id: owned.request, code: "FENCE-" + runId.slice(0, 12), customerId: owned.customer,
      vehicleId: owned.vehicle, category: "maintenance", title: "PostgreSQL financial fence test",
      description: "Isolated integration fixture", mediaUrls: "[]", address: "Test fixture",
      lat: 0, lng: 0,
    },
  });
  await prisma.job.create({
    data: { id: owned.job, code: "FENCE-JOB-" + runId.slice(0, 12), requestId: owned.request, technicianId: owned.technician },
  });
  await prisma.invoice.create({
    data: {
      id: owned.invoice, code: "FENCE-INV-" + runId.slice(0, 12), jobId: owned.job,
      total: totalIrr, currency: "IRR", financialUnitStatus: "VERIFIED_IRR", status: "SENT",
    },
  });
  await prisma.billingCase.create({
    data: { id: owned.billingCase, jobId: owned.job, customerId: owned.customer, invoiceId: owned.invoice },
  });
}

async function seedAttempt(input: {
  purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE";
  amountIrr: number;
  status?: string;
  invoiceLinked?: boolean;
}) {
  const orderId = "fence-order:" + randomUUID();
  const authority = "fence-authority:" + randomUUID();
  const attempt = await prisma.paymentAttempt.create({
    data: {
      orderId,
      idempotencyKey: "fence-idem:" + randomUUID(),
      requestFingerprint: "sha256:" + "a".repeat(64),
      payerUserId: owned.customerUser,
      billingCaseId: owned.billingCase,
      invoiceId: input.invoiceLinked ? owned.invoice : null,
      activeInvoiceId: input.purpose === "INVOICE_PAYMENT" && input.invoiceLinked ? owned.invoice : null,
      purpose: input.purpose,
      provider: "ZARINPAL",
      status: input.status ?? "VERIFYING",
      amountIrr: BigInt(input.amountIrr),
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      providerAuthority: authority,
      expiresAt: new Date(Date.now() + 30 * 60_000),
    },
  });
  return { attempt, orderId, authority };
}

async function verifyAttempt(seed: Awaited<ReturnType<typeof seedAttempt>>) {
  return recordZarinpalVerifiedReceiptAtomically(prisma, {
    orderId: seed.attempt.orderId,
    authority: seed.authority,
    amountIrr: Number(seed.attempt.amountIrr),
    providerReferenceId: "fence-provider-ref:" + randomUUID(),
    verificationEvidenceHash: "sha256:" + "b".repeat(64),
    verifiedAt: new Date(),
  });
}

function reservationInput(idempotencyKey: string) {
  return {
    invoiceId: owned.invoice,
    payerUserId: owned.customerUser,
    customerId: owned.customer,
    idempotencyKey,
    expiresAt: new Date(Date.now() + 30 * 60_000),
  };
}

async function cleanup() {
  await prisma.advanceApplication.deleteMany({ where: { invoiceId: owned.invoice } });
  await prisma.invoicePaymentApplication.deleteMany({ where: { invoiceId: owned.invoice } });
  await prisma.customerAdvance.deleteMany({ where: { billingCaseId: owned.billingCase } });
  await prisma.paymentReceipt.deleteMany({ where: { billingCaseId: owned.billingCase } });
  await prisma.paymentAttempt.deleteMany({ where: { billingCaseId: owned.billingCase } });
  await prisma.billingCase.deleteMany({ where: { id: owned.billingCase } });
  await prisma.invoice.deleteMany({ where: { id: owned.invoice } });
  await prisma.job.deleteMany({ where: { id: owned.job } });
  await prisma.serviceRequest.deleteMany({ where: { id: owned.request } });
  await prisma.vehicle.deleteMany({ where: { id: owned.vehicle } });
  await prisma.technician.deleteMany({ where: { id: owned.technician } });
  await prisma.customer.deleteMany({ where: { id: owned.customer } });
  await prisma.user.deleteMany({ where: { id: { in: [owned.customerUser, owned.technicianUser] } } });
}

describe.skipIf(!isPostgres)("production BillingCase services on PostgreSQL", () => {
  beforeAll(async () => {
    await seedInvoice();
  });
  afterAll(async () => {
    try { await cleanup(); } finally { await prisma.$disconnect(); }
  });

  it("applies a verified same-case advance through the production service and reserves only the remaining IRR due", async () => {
    const advanceAttempt = await seedAttempt({ purpose: "CUSTOMER_ADVANCE", amountIrr: 30_000 });
    await verifyAttempt(advanceAttempt);

    const applied = await applyAvailableCustomerAdvancesToInvoice(prisma, owned.invoice);
    expect(applied).toMatchObject({ status: "APPLIED", applicationsCreated: 1, appliedAmountIrr: 30_000 });
    expect(applied.snapshot.amountDueIrr).toBe(70_000);
    expect(applied.snapshot.unappliedAdvanceIrr).toBe(0);

    const reserved = await reserveZarinpalInvoicePaymentAttempt(prisma, reservationInput("fence-reserve-after-advance:" + runId));
    expect(reserved.amountIrr).toBe(70_000);
    expect(reserved.attempt.amountIrr).toBe(BigInt(70_000));
  });

  it("records a verified invoice callback through the production service and prevents a stale second reservation", async () => {
    await cleanup();
    await seedInvoice();
    const initial = await reserveZarinpalInvoicePaymentAttempt(prisma, reservationInput("fence-initial-invoice-payment:" + runId));
    await prisma.paymentAttempt.update({
      where: { id: initial.attempt.id },
      data: { status: "VERIFYING", providerAuthority: "fence-callback-authority:" + runId },
    });
    const callbackAttempt = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: initial.attempt.id } });
    const receipt = await recordZarinpalVerifiedReceiptAtomically(prisma, {
      orderId: callbackAttempt.orderId,
      authority: "fence-callback-authority:" + runId,
      amountIrr: initial.amountIrr,
      providerReferenceId: "fence-callback-ref:" + runId,
      verificationEvidenceHash: "sha256:" + "c".repeat(64),
      verifiedAt: new Date(),
    });
    expect(receipt.alreadyRecorded).toBe(false);

    await expect(
      reserveZarinpalInvoicePaymentAttempt(prisma, reservationInput("fence-stale-reservation:" + runId)),
    ).rejects.toMatchObject({ code: "INVOICE_BALANCE_ALREADY_COVERED" });
    const snapshot = await prisma.invoice.findUniqueOrThrow({
      where: { id: owned.invoice },
      include: { invoicePaymentApplications: true },
    });
    expect(snapshot.invoicePaymentApplications).toHaveLength(1);
    expect(snapshot.invoicePaymentApplications[0].amountIrr).toBe(BigInt(100_000));
  });

  it("blocks invoice reservation while a pre-invoice customer-advance attempt is active", async () => {
    await cleanup();
    await seedInvoice();
    await seedAttempt({ purpose: "CUSTOMER_ADVANCE", amountIrr: 30_000, status: "VERIFYING", invoiceLinked: false });
    await expect(
      reserveZarinpalInvoicePaymentAttempt(prisma, reservationInput("fence-reserve-during-advance:" + runId)),
    ).rejects.toMatchObject({ code: "ACTIVE_PAYMENT_ATTEMPT_EXISTS" });
    const invoiceAttempts = await prisma.paymentAttempt.count({
      where: { billingCaseId: owned.billingCase, purpose: "INVOICE_PAYMENT" },
    });
    expect(invoiceAttempts).toBe(0);
  });
});
