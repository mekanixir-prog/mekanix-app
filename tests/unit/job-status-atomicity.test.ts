// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getD1Binding: vi.fn() }));
vi.mock("@/lib/idempotency", () => ({ getD1Binding: mocks.getD1Binding }));

import {
  JobStatusConflictError,
  transitionJobStatusAtomically,
} from "@/lib/job-status-atomic";

const input = {
  jobId: "job-1",
  requestId: "request-1",
  technicianId: "technician-1",
  actorRole: "TECHNICIAN" as const,
  actorTechnicianId: "technician-1",
  currentStatus: "REQUESTED",
  expectedUpdatedAt: new Date("2026-11-06T10:00:00.000Z"),
  nextStatus: "REJECTED",
  updates: {},
} as const;

beforeEach(() => mocks.getD1Binding.mockResolvedValue(null));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("atomic job status writer", () => {
  it("updates the job, reopens the request, and releases the technician in one Prisma transaction", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      technician: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const db = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    } as any;

    await expect(transitionJobStatusAtomically(db, input)).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: {
        id: input.jobId,
        status: input.currentStatus,
        technicianId: input.actorTechnicianId,
        updatedAt: input.expectedUpdatedAt,
        request: { is: { id: input.requestId, matchedTechId: input.technicianId } },
      },
      data: { status: "REJECTED" },
    });
    expect(tx.serviceRequest.updateMany).toHaveBeenCalledWith({
      where: { id: input.requestId, matchedTechId: input.technicianId },
      data: { status: "OPEN", matchedTechId: null },
    });
    expect(tx.technician.updateMany).toHaveBeenCalledWith({
      where: {
        id: input.technicianId,
        status: "ON_JOB",
        jobsAssigned: {
          none: {
            status: {
              in: [
                "REQUESTED", "ACCEPTED", "EN_ROUTE", "ARRIVED",
                "DIAGNOSING", "REPAIRING", "WAITING_APPROVAL",
              ],
            },
          },
        },
      },
      data: { status: "ONLINE" },
    });
  });

  it("does not update the request when the job status compare-and-set loses", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, input))
      .rejects.toBeInstanceOf(JobStatusConflictError);
    expect(tx.serviceRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.technician.updateMany).not.toHaveBeenCalled();
  });

  it("rolls back the job transition when the linked request cannot be changed", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, input))
      .rejects.toBeInstanceOf(JobStatusConflictError);
    expect(tx.technician.updateMany).not.toHaveBeenCalled();
  });

  it("uses only scalar job updates for ACCEPTED and keeps the request unchanged", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;
    const acceptedInput = {
      ...input,
      nextStatus: "ACCEPTED" as const,
      updates: { startedAt: new Date("2026-11-01T09:00:00.000Z") },
    };

    await expect(transitionJobStatusAtomically(db, acceptedInput)).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: { id: input.jobId, status: input.currentStatus, technicianId: input.actorTechnicianId, updatedAt: input.expectedUpdatedAt },
      data: { status: "ACCEPTED", startedAt: acceptedInput.updates.startedAt },
    });
    expect(tx.serviceRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.technician.updateMany).not.toHaveBeenCalled();
  });

  it("requires an invoice exactly on the REPAIRING to WAITING_APPROVAL transition", async () => {
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "WAITING_APPROVAL",
    })).rejects.toBeInstanceOf(JobStatusConflictError);

    const invoice = {
      id: "invoice-1", code: "INV-1", jobId: input.jobId,
      laborHours: 1, laborRate: 1, laborTotal: 1, partsTotal: 0,
      travelFee: 0, inspectionFee: 0, emergencyFee: 0,
      subtotal: 1, taxRate: 0, taxTotal: 0, discount: 0, total: 1,
      currency: "IRR", pricingVersion: "rate-card-1",
      financialUnitStatus: "VERIFIED_IRR" as const, status: "SENT" as const, notes: "",
    };
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REQUESTED",
      nextStatus: "ACCEPTED",
      invoice,
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(mocks.getD1Binding).not.toHaveBeenCalled();
  });

  it.each([
    { laborTotal: 18_000_000.5 },
    { total: Number.MAX_SAFE_INTEGER + 1 },
    { currency: "USD" },
    { financialUnitStatus: "UNVERIFIED" },
    { subtotal: 39_000_001 },
    { taxRate: 0.09 },
    { discount: 1 },
    { laborHours: 1.5 },
    { pricingVersion: "legacy-hourly" },
  ])("rejects an invalid invoice before either database adapter writes", async (overrides) => {
    const validInvoice = {
      id: "invoice-1",
      code: "INV-123456789ABC",
      jobId: input.jobId,
      laborHours: 1,
      laborRate: 18_000_000,
      laborTotal: 18_000_000,
      partsTotal: 10_000_000,
      travelFee: 5_000_000,
      inspectionFee: 6_000_000,
      emergencyFee: 0,
      subtotal: 39_000_000,
      taxRate: 0,
      taxTotal: 0,
      discount: 0,
      total: 39_000_000,
      currency: "IRR",
      pricingVersion: "rate-card-2",
      financialUnitStatus: "VERIFIED_IRR" as const,
      status: "SENT" as const,
      notes: "Fixed-fee estimate",
    };
    const db = { $transaction: vi.fn() } as any;
    mocks.getD1Binding.mockResolvedValue(null);

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "WAITING_APPROVAL",
      invoice: { ...validInvoice, ...overrides } as typeof validInvoice,
    })).rejects.toBeInstanceOf(JobStatusConflictError);

    expect(mocks.getD1Binding).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a partial or malformed commercial-policy invoice snapshot before writes", async () => {
    const validInvoice = {
      id: "invoice-1", code: "INV-123456789ABC", jobId: input.jobId,
      laborHours: 1, laborRate: 1, laborTotal: 1, partsTotal: 0,
      travelFee: 0, inspectionFee: 0, emergencyFee: 0,
      subtotal: 1, taxRate: 0, taxTotal: 0, discount: 0, total: 1,
      currency: "IRR", pricingVersion: "rate-card-1",
      financialUnitStatus: "VERIFIED_IRR" as const, status: "SENT" as const, notes: "",
    };
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input, currentStatus: "REPAIRING", nextStatus: "WAITING_APPROVAL",
      invoice: { ...validInvoice, commercialPolicyVersion: 2 },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    await expect(transitionJobStatusAtomically(db, {
      ...input, currentStatus: "REPAIRING", nextStatus: "WAITING_APPROVAL",
      invoice: {
        ...validInvoice, commercialPolicyVersion: 2,
        commercialPolicySnapshot: JSON.stringify({ schemaVersion: 2, version: 3, currency: "IRR", capturedAt: "2026-11-29T10:00:00.000Z", policy: {} }),
      },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("creates the approval invoice inside the same Prisma transaction as WAITING_APPROVAL", async () => {
    const invoice = {
      id: "invoice-1",
      code: "INV-123456789ABC",
      jobId: input.jobId,
      laborHours: 1,
      laborRate: 18_000_000,
      laborTotal: 18_000_000,
      partsTotal: 10_000_000,
      travelFee: 5_000_000,
      inspectionFee: 6_000_000,
      emergencyFee: 0,
      subtotal: 39_000_000,
      taxRate: 0,
      taxTotal: 0,
      discount: 0,
      total: 39_000_000,
      currency: "IRR",
      pricingVersion: "rate-card-2",
      financialUnitStatus: "VERIFIED_IRR" as const,
      status: "SENT" as const,
      notes: "Fixed-fee rate card rate-card-2; service periodic. Warranty terms follow the approved service agreement.",
    };
    const tx = {
      job: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ request: { customerId: "customer-1" } }),
      },
      invoice: { create: vi.fn().mockResolvedValue(invoice) },
      billingCase: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({
          id: "billing-case-1", jobId: input.jobId, customerId: "customer-1",
          invoiceId: invoice.id, status: "INVOICED",
        }),
      },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "WAITING_APPROVAL",
      invoice,
    })).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: { id: input.jobId, status: "REPAIRING", technicianId: input.actorTechnicianId, updatedAt: input.expectedUpdatedAt },
      data: { status: "WAITING_APPROVAL", customerApproved: false },
    });
    expect(tx.invoice.create).toHaveBeenCalledWith({ data: invoice });
    expect(tx.billingCase.upsert).toHaveBeenCalledWith({
      where: { jobId: input.jobId },
      create: { jobId: input.jobId, customerId: "customer-1", invoiceId: invoice.id, status: "INVOICED" },
      update: { invoiceId: invoice.id, status: "INVOICED" },
    });
    expect(invoice).toMatchObject({ inspectionFee: 6_000_000, emergencyFee: 0, financialUnitStatus: "VERIFIED_IRR" });
  });

  it("sets the escrow hold in the same transaction as job completion", async () => {
    const holdUntil = new Date("2026-11-03T12:00:00.000Z");
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      walletTransaction: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      technician: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "COMPLETED",
      prepayPaid: true,
      holdUntil,
    })).resolves.toBeUndefined();
    expect(tx.walletTransaction.updateMany).toHaveBeenCalledWith({
      where: { jobId: input.jobId, status: "PENDING", kind: "PREPAY" },
      data: { holdUntil },
    });
  });

  it("rejects paid-prepay completion without a hold deadline or explicit prepay state", async () => {
    const db = { $transaction: vi.fn() } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "COMPLETED",
      prepayPaid: true,
      holdUntil: null,
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "COMPLETED",
      holdUntil: null,
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("rolls back completion when a paid PREPAY transaction cannot be scheduled", async () => {
    const holdUntil = new Date("2026-11-03T12:00:00.000Z");
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      walletTransaction: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      technician: { updateMany: vi.fn() },
      serviceRequest: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "COMPLETED",
      prepayPaid: true,
      holdUntil,
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(tx.technician.updateMany).not.toHaveBeenCalled();
  });

  it("does not require or update an escrow row when the job has no paid prepay", async () => {
    const holdUntil = new Date("2026-11-03T12:00:00.000Z");
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      walletTransaction: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "COMPLETED",
      prepayPaid: false,
      holdUntil,
    })).resolves.toBeUndefined();
    expect(tx.walletTransaction.updateMany).not.toHaveBeenCalled();
  });

  it("requires a stored customer approval before a technician can start repair", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "WAITING_APPROVAL",
      nextStatus: "REPAIRING",
      updates: {},
    })).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: {
        id: input.jobId,
        status: "WAITING_APPROVAL",
        technicianId: input.actorTechnicianId,
        updatedAt: input.expectedUpdatedAt,
        customerApproved: true,
      },
      data: { status: "REPAIRING" },
    });
  });

  it("rejects technician identity mismatch and status-incompatible scalar updates", async () => {
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      actorTechnicianId: "another-technician",
      nextStatus: "ACCEPTED",
      updates: { startedAt: new Date("2026-11-06T10:01:00.000Z") },
    })).rejects.toBeInstanceOf(JobStatusConflictError);

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      nextStatus: "EN_ROUTE",
      updates: { completedAt: new Date("2026-11-06T10:01:00.000Z") },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("enforces the exact technician transition matrix before either database adapter writes", async () => {
    const invalidTransitions = [
      { currentStatus: "REQUESTED" as const, nextStatus: "EN_ROUTE" as const },
      { currentStatus: "REQUESTED" as const, nextStatus: "REPAIRING" as const },
      { currentStatus: "ACCEPTED" as const, nextStatus: "COMPLETED" as const },
      { currentStatus: "ARRIVED" as const, nextStatus: "COMPLETED" as const },
      { currentStatus: "REPAIRING" as const, nextStatus: "ACCEPTED" as const },
      { currentStatus: "DIAGNOSING" as const, nextStatus: "COMPLETED" as const },
    ];

    for (const transition of invalidTransitions) {
      const prismaDb = { $transaction: vi.fn() } as any;
      mocks.getD1Binding.mockResolvedValue(null);
      await expect(transitionJobStatusAtomically(prismaDb, {
        ...input,
        ...transition,
        updates: {},
      })).rejects.toBeInstanceOf(JobStatusConflictError);
      expect(prismaDb.$transaction).not.toHaveBeenCalled();

      const d1 = {
        prepare: vi.fn(() => ({ bind: vi.fn(() => ({})) })),
        batch: vi.fn(),
      };
      const d1Db = {} as any;
      mocks.getD1Binding.mockResolvedValue(d1);
      await expect(transitionJobStatusAtomically(d1Db, {
        ...input,
        ...transition,
        updates: {},
      })).rejects.toBeInstanceOf(JobStatusConflictError);
      expect(d1.batch).not.toHaveBeenCalled();
      expect(d1.prepare).not.toHaveBeenCalled();
    }
  });

  it("documents the explicit ADMIN role-matrix bypass while retaining universal lifecycle guards", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      actorRole: "ADMIN",
      actorTechnicianId: null,
      nextStatus: "EN_ROUTE",
      updates: {},
    })).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: { id: input.jobId, status: input.currentStatus, updatedAt: input.expectedUpdatedAt },
      data: { status: "EN_ROUTE" },
    });

    const invalidAdminDb = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(invalidAdminDb, {
      ...input,
      actorRole: "ADMIN",
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL",
      nextStatus: "COMPLETED",
      updates: {},
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(invalidAdminDb.$transaction).not.toHaveBeenCalled();
  });

  it("does not allow a technician to set the customer approval flag", async () => {
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      updates: { customerApproved: true },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("does not allow completion directly from WAITING_APPROVAL", async () => {
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "WAITING_APPROVAL",
      nextStatus: "COMPLETED",
      updates: { completedAt: new Date("2026-11-07T10:00:00.000Z") },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects job completion before the repair stage", async () => {
    const db = { $transaction: vi.fn() } as any;
    await expect(transitionJobStatusAtomically(db, {
      ...input,
      currentStatus: "DIAGNOSING",
      nextStatus: "COMPLETED",
      updates: { completedAt: new Date("2026-11-07T10:00:00.000Z") },
    })).rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("allows a customer to record approval without changing the waiting status", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) } as any;

    await expect(transitionJobStatusAtomically(db, {
      ...input,
      actorRole: "CUSTOMER",
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL",
      nextStatus: "WAITING_APPROVAL",
      updates: { customerApproved: true },
    })).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith({
      where: { id: input.jobId, status: "WAITING_APPROVAL", updatedAt: input.expectedUpdatedAt },
      data: { status: "WAITING_APPROVAL", customerApproved: true },
    });
  });

  it("uses one D1 batch for job, request, and technician updates", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const d1 = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          statements.push({ sql, values });
          return { sql, values };
        },
      }),
      batch: vi.fn(async (_statements: unknown[]) => []),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const db = {} as any;

    await expect(transitionJobStatusAtomically(db, input)).resolves.toBeUndefined();
    expect(d1.batch).toHaveBeenCalledTimes(1);
    expect(d1.batch.mock.calls[0][0]).toHaveLength(5);
    expect(statements[0].sql).toContain('UPDATE "Job"');
    expect(statements[0].sql).toContain('"updatedAt" = ?');
    expect(statements[0].values.slice(-6)).toEqual([
      input.jobId,
      input.currentStatus,
      input.expectedUpdatedAt.toISOString(),
      input.actorTechnicianId,
      input.requestId,
      input.technicianId,
    ]);
    expect(statements[1].sql).toContain("json_extract");
    expect(statements[2].sql).toContain('UPDATE "ServiceRequest"');
    expect(statements[3].sql).toContain("json_extract");
    expect(statements[4].sql).toContain('UPDATE "Technician"');
  });

  it("inserts the invoice and asserts it inside the same D1 batch", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const d1 = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          statements.push({ sql, values });
          return { sql, values };
        },
      }),
      batch: vi.fn(async (_statements: unknown[]) => []),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const invoice = {
      id: "invoice-1",
      code: "INV-123456789ABC",
      jobId: input.jobId,
      laborHours: 1,
      laborRate: 18_000_000,
      laborTotal: 18_000_000,
      partsTotal: 10_000_000,
      travelFee: 5_000_000,
      inspectionFee: 6_000_000,
      emergencyFee: 0,
      subtotal: 39_000_000,
      taxRate: 0,
      taxTotal: 0,
      discount: 0,
      total: 39_000_000,
      currency: "IRR",
      pricingVersion: "rate-card-2",
      financialUnitStatus: "VERIFIED_IRR" as const,
      status: "SENT" as const,
      notes: "Fixed-fee rate card rate-card-2; service periodic. Warranty terms follow the approved service agreement.",
    };

    await expect(transitionJobStatusAtomically({} as any, {
      ...input,
      currentStatus: "REPAIRING",
      nextStatus: "WAITING_APPROVAL",
      invoice,
    })).resolves.toBeUndefined();

    expect(d1.batch.mock.calls[0][0]).toHaveLength(8);
    expect(statements[0].sql).toContain('"customerApproved" = ?');
    expect(statements[0].values).toContain(0);
    expect(statements[2].sql).toContain('INSERT INTO "BillingCase"');
    expect(statements[3].sql).toContain("json_extract");
    expect(statements[4].sql).toContain('INSERT INTO "Invoice"');
    expect(statements[4].sql).toContain('"inspectionFee"');
    expect(statements[4].sql).toContain('"emergencyFee"');
    expect(statements[4].sql).toContain('"financialUnitStatus"');
    expect(statements[4].values).toHaveLength(27);
    expect(statements[4].values).toContain("invoice-1");
    expect(statements[4].values).toContain(6_000_000);
    expect(statements[4].values).toContain("VERIFIED_IRR");
    expect(statements[4].values).toContain("rate-card-2");
    expect(statements[5].sql).toContain("json_extract");
    expect(statements[6].sql).toContain('UPDATE "BillingCase"');
    expect(statements[7].sql).toContain("json_extract");
  });

  it("does not release a technician for non-terminal status changes", async () => {
    const d1 = {
      prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
      batch: vi.fn(async (_statements: unknown[]) => [{ meta: { changes: 1 } }]),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const db = {} as any;
    const acceptedInput = { ...input, nextStatus: "ACCEPTED" as const, updates: { startedAt: new Date() } };

    await expect(transitionJobStatusAtomically(db, acceptedInput)).resolves.toBeUndefined();
    expect(d1.batch.mock.calls[0][0]).toHaveLength(2);
  });

  it("returns a conflict when the D1 job compare-and-set fails", async () => {
    const d1 = {
      prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
      batch: vi.fn(async (_statements: unknown[]) => { throw new Error("malformed JSON"); }),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const db = {} as any;

    await expect(transitionJobStatusAtomically(db, input))
      .rejects.toBeInstanceOf(JobStatusConflictError);
  });

  it("allows customer approval only as a same-status approval mutation", async () => {
    const tx = {
      job: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceRequest: { updateMany: vi.fn() },
      technician: { updateMany: vi.fn() },
    };
    const db = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    } as any;
    const approvalInput = {
      ...input,
      actorRole: "CUSTOMER" as const,
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL" as const,
      nextStatus: "WAITING_APPROVAL" as const,
      updates: { customerApproved: true },
    };

    await expect(transitionJobStatusAtomically(db, approvalInput)).resolves.toBeUndefined();
    expect(tx.job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "WAITING_APPROVAL" }),
      data: { status: "WAITING_APPROVAL", customerApproved: true },
    }));
  });

  it("rejects a customer attempt to complete a job through approval before any database write", async () => {
    const db = { $transaction: vi.fn() } as any;
    const invalidInput = {
      ...input,
      actorRole: "CUSTOMER" as const,
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL" as const,
      nextStatus: "COMPLETED" as const,
      updates: { customerApproved: true },
    };

    await expect(transitionJobStatusAtomically(db, invalidInput))
      .rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it("rejects FLEET_MANAGER job transitions before any database write", async () => {
    const db = { $transaction: vi.fn() } as any;
    const fleetInput = {
      ...input,
      actorRole: "FLEET_MANAGER" as any,
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL" as const,
      nextStatus: "REPAIRING" as const,
      updates: {},
    };

    await expect(transitionJobStatusAtomically(db, fleetInput))
      .rejects.toBeInstanceOf(JobStatusConflictError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

});
