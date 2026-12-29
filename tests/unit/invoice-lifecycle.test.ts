// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  participant: vi.fn(),
  technician: vi.fn(),
  invoiceFindUnique: vi.fn(),
  invoiceCreate: vi.fn(),
  invoiceUpdate: vi.fn(),
  invoiceUpdateMany: vi.fn(),
  billingCaseFindUnique: vi.fn(),
  billingCaseCreate: vi.fn(),
  billingCaseUpdate: vi.fn(),
  billingCaseUpsert: vi.fn(),
  transaction: vi.fn(),
  jobFindUnique: vi.fn(),
  jobUpdateMany: vi.fn(),
  transition: vi.fn(),
  taxFindUnique: vi.fn(),
  notificationCreate: vi.fn(),
  messageCreate: vi.fn(),
  walletTransactionFindUnique: vi.fn(),
  walletLedgerFindUnique: vi.fn(),
  postInvoiceIssuedToLedger: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({ requireAuth: mocks.auth }));
vi.mock("@/lib/auth", () => ({
  requireJobParticipant: mocks.participant,
  getTechnicianFromSession: mocks.technician,
}));
vi.mock("@/lib/job-status-atomic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/job-status-atomic")>();
  return {
    ...actual,
    transitionJobStatusAtomically: mocks.transition,
  };
});
vi.mock("@/lib/finance/financial-source-posting", () => ({
  postInvoiceIssuedToLedger: mocks.postInvoiceIssuedToLedger,
}));

vi.mock("@/lib/db-access", () => ({
  getDbForLib: vi.fn(async () => ({
    $transaction: mocks.transaction,
    invoice: {
      findUnique: mocks.invoiceFindUnique,
      create: mocks.invoiceCreate,
      update: mocks.invoiceUpdate,
      updateMany: mocks.invoiceUpdateMany,
    },
    job: {
      findUnique: mocks.jobFindUnique,
      updateMany: mocks.jobUpdateMany,
    },
    billingCase: {
      findUnique: mocks.billingCaseFindUnique,
      create: mocks.billingCaseCreate,
      update: mocks.billingCaseUpdate,
      upsert: mocks.billingCaseUpsert,
    },
    platformSetting: { findUnique: vi.fn().mockResolvedValue(null) },
    servicePackage: { findUnique: vi.fn().mockResolvedValue(null) },
    notification: { create: mocks.notificationCreate },
    message: { create: mocks.messageCreate },
    walletTransaction: { findUnique: mocks.walletTransactionFindUnique },
    walletLedger: { findUnique: mocks.walletLedgerFindUnique },
  })),
}));

import { GET as getInvoice, POST as createInvoice } from "@/app/api/invoices/route";
import { PATCH as patchInvoice } from "@/app/api/invoices/[id]/route";

function postRequest(body: unknown) {
  return new Request("https://mekanix.test/api/invoices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchRequest(body: unknown) {
  return new Request("https://mekanix.test/api/invoices/inv-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const existingInvoice = {
  id: "inv-1",
  jobId: "job-1",
  code: "INV-EXISTING",
  status: "SENT",
  total: 1200,
  currency: "IRR",
  financialUnitStatus: "VERIFIED_IRR",
};

const pricingJob = {
  id: "job-1",
  technicianId: "technician-1",
  updatedAt: new Date("2026-12-20T10:00:00.000Z"),
  status: "WAITING_APPROVAL",
  parts: [{ financialUnitStatus: "VERIFIED_IRR", unitPrice: 100, quantity: 2 }],
  technician: {
    financialUnitStatus: "VERIFIED_IRR", hourlyRate: 200, travelFeeBase: 50,
    inspectionFee: 20, inspectionFeeHeavy: 50, lat: null, lng: null,
    user: { id: "technician-user-1", name: "Technician" },
  },
  tracking: [],
  request: {
    customerId: "customer-1",
    updatedAt: new Date("2026-12-20T10:00:00.000Z"),
    customer: { user: { id: "customer-1", name: "Customer" } },
    category: "diagnostic", urgency: "NORMAL", lat: 35.7, lng: 51.4,
    vehicle: { type: "CAR" },
  },
};

const refreshedJob = {
  id: "job-1",
  request: { customerId: "customer-1", customer: { user: { id: "customer-1", name: "Customer" } } },
  technician: { user: { id: "technician-user-1", name: "Technician" } },
};

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  mocks.auth.mockResolvedValue({ userId: "admin-1", role: "ADMIN" });
  mocks.participant.mockResolvedValue(null);
  mocks.technician.mockResolvedValue(null);
  mocks.invoiceFindUnique.mockImplementation(async ({ where }: { where: { id?: string; jobId?: string } }) => {
    if (where.id === "inv-1") return existingInvoice;
    if (where.jobId === "job-1" && mocks.invoiceCreate.mock.calls.length > 0) return existingInvoice;
    return null;
  });
  mocks.invoiceCreate.mockResolvedValue(existingInvoice);
  mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback({
    invoice: { create: mocks.invoiceCreate },
    job: { findUnique: mocks.jobFindUnique },
    billingCase: { findUnique: mocks.billingCaseFindUnique, upsert: mocks.billingCaseUpsert },
  }));
  mocks.invoiceUpdate.mockResolvedValue(existingInvoice);
  mocks.invoiceUpdateMany.mockResolvedValue({ count: 1 });
  mocks.jobFindUnique.mockResolvedValue(pricingJob);
  mocks.jobUpdateMany.mockResolvedValue({ count: 1 });
  mocks.billingCaseFindUnique.mockResolvedValue(null);
  mocks.billingCaseCreate.mockResolvedValue({
    id: "billing-case-1", jobId: "job-1", customerId: "customer-1", invoiceId: null, status: "OPEN",
  });
  mocks.billingCaseUpdate.mockResolvedValue({
    id: "billing-case-1", jobId: "job-1", customerId: "customer-1", invoiceId: "inv-1", status: "INVOICED",
  });
  mocks.billingCaseUpsert.mockResolvedValue({
    id: "billing-case-1", jobId: "job-1", customerId: "customer-1", invoiceId: "inv-1", status: "INVOICED",
  });
  mocks.transition.mockResolvedValue(undefined);
  mocks.taxFindUnique.mockResolvedValue(null);
  mocks.notificationCreate.mockResolvedValue({});
  mocks.messageCreate.mockResolvedValue({});
  mocks.walletTransactionFindUnique.mockResolvedValue(null);
  mocks.walletLedgerFindUnique.mockResolvedValue(null);
  mocks.postInvoiceIssuedToLedger.mockResolvedValue({ ok: true, status: "POSTED", journalId: "invoice-journal" });
});

describe("POST /api/invoices lifecycle", () => {
  it("returns the invoice already created by the current-main job-status flow", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(existingInvoice);

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(existingInvoice);
    expect(mocks.postInvoiceIssuedToLedger).toHaveBeenCalledWith(expect.any(Object), "inv-1");
    expect(mocks.jobFindUnique).toHaveBeenCalledWith({
      where: { id: "job-1" },
      select: { id: true, request: { select: { customerId: true } } },
    });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("does not return an existing invoice when its job has a legacy prepayment marker", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      job: { prepayPaid: true },
    });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: "JOB_PREPAY_MARKER_PRESENT",
    });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("returns the winning invoice when concurrent issuance loses the unique jobId race", async () => {
    mocks.invoiceFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existingInvoice);
    mocks.jobFindUnique
      .mockResolvedValueOnce(pricingJob)
      .mockResolvedValueOnce(refreshedJob);
    const uniqueError = Object.assign(new Error("unique constraint"), { code: "P2002" });
    mocks.invoiceCreate.mockRejectedValueOnce(uniqueError);

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(existingInvoice);
    expect(mocks.invoiceCreate).toHaveBeenCalledTimes(1);
    expect(mocks.notificationCreate).not.toHaveBeenCalled();
  });

  it("does not return a raced invoice when its job has a legacy prepayment marker", async () => {
    mocks.invoiceFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...existingInvoice, job: { prepayPaid: true } });
    mocks.jobFindUnique.mockResolvedValueOnce(pricingJob);
    const uniqueError = Object.assign(new Error("unique constraint"), { code: "P2002" });
    mocks.invoiceCreate.mockRejectedValueOnce(uniqueError);

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: "JOB_PREPAY_MARKER_PRESENT",
    });
    expect(mocks.notificationCreate).not.toHaveBeenCalled();
  });

  it("issues customer invoices from the canonical IRR rate card independently of legacy technician compensation provenance", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({
      ...pricingJob,
      technician: { ...pricingJob.technician, financialUnitStatus: "UNVERIFIED", hourlyRate: 999_999_999 },
    });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(200);
    expect(mocks.invoiceCreate).toHaveBeenCalledTimes(1);
    const createdInvoice = mocks.invoiceCreate.mock.calls[0]?.[0]?.data;
    expect(createdInvoice).toMatchObject({
      laborTotal: 8_000_000,
      partsTotal: 200,
      travelFee: 5_000_000,
      inspectionFee: 6_000_000,
      total: 19_000_200,
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
    });
    expect(createdInvoice.laborTotal).not.toBe(999_999_999);
  });

  it("rejects invoice issuance when any persisted part lacks row-level IRR provenance", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({
      ...pricingJob,
      parts: [{ financialUnitStatus: "UNVERIFIED", unitPrice: 100, quantity: 2 }],
    });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "JOB_PART_CURRENCY_UNVERIFIED" });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("blocks invoice issuance when the job has a legacy prepayment marker", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({ ...pricingJob, prepayPaid: true });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PREPAY_RECONCILIATION_REQUIRED", reason: "JOB_PREPAY_MARKER_PRESENT" });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("blocks invoice issuance when orphaned legacy prepayment rows exist", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({ ...pricingJob, prepayPaid: false });
    mocks.walletTransactionFindUnique.mockResolvedValueOnce({ id: "legacy-prepay-row" });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PREPAY_RECONCILIATION_REQUIRED", reason: "ORPHAN_LEGACY_PREPAY_RECORDS" });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("creates an invoice using fixed IRR labor, dispatch, and inspection rates", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce(pricingJob).mockResolvedValueOnce(refreshedJob);

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(200);
    const payload = mocks.invoiceCreate.mock.calls[0][0].data;
    expect(payload).toMatchObject({
      laborHours: 1,
      laborRate: 8_000_000,
      laborTotal: 8_000_000,
      partsTotal: 200,
      travelFee: 5_000_000,
      inspectionFee: 6_000_000,
      emergencyFee: 0,
      subtotal: 19_000_200,
      taxRate: 0,
      taxTotal: 0,
      total: 19_000_200,
      currency: "IRR",
      pricingVersion: "rate-card-1",
      financialUnitStatus: "VERIFIED_IRR",
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.billingCaseUpsert).toHaveBeenCalledWith({
      where: { jobId: "job-1" },
      create: {
        jobId: "job-1",
        customerId: "customer-1",
        invoiceId: expect.any(String),
        status: "INVOICED",
      },
      update: { invoiceId: expect.any(String), status: "INVOICED" },
    });
  });

  it("persists and exposes emergency surcharge separately from fixed labor", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({
      ...pricingJob,
      request: { ...pricingJob.request, urgency: "EMERGENCY" },
    }).mockResolvedValueOnce(refreshedJob);

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(200);
    expect(mocks.invoiceCreate.mock.calls[0][0].data).toMatchObject({
      laborTotal: 8_000_000,
      emergencyFee: 2_400_000,
      subtotal: 21_400_200,
      total: 21_400_200,
    });
  });

  it("fails closed when a service category has no tariff mapping", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({
      ...pricingJob,
      request: { ...pricingJob.request, category: "unknown-service" },
    });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "SERVICE_RATE_MAPPING_REQUIRED" });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("requires explicit minor or major classification for engine repairs", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({
      ...pricingJob,
      request: { ...pricingJob.request, category: "engine repair" },
    });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "SERVICE_RATE_MAPPING_REQUIRED" });
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("does not issue an invoice before the job reaches post-repair approval", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce({ ...pricingJob, status: "IN_SERVICE" });

    const response = await createInvoice(postRequest({ jobId: "job-1" }));
    expect(response.status).toBe(409);
    expect(mocks.invoiceCreate).not.toHaveBeenCalled();
  });

  it("ignores client-supplied hourly values and keeps the server fixed-fee tariff", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce(null);
    mocks.jobFindUnique.mockResolvedValueOnce(pricingJob).mockResolvedValueOnce(refreshedJob);

    const response = await createInvoice(postRequest({ jobId: "job-1", laborHours: 22, laborRate: 1 }));
    expect(response.status).toBe(200);
    expect(mocks.invoiceCreate.mock.calls[0][0].data.laborHours).toBe(1);
    expect(mocks.invoiceCreate.mock.calls[0][0].data.laborTotal).toBe(8_000_000);
  });

});

describe("PATCH /api/invoices/[id] status transitions", () => {
  it("records customer estimate approval through the atomic job-status writer", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    const updatedAt = new Date("2026-11-07T10:00:00.000Z");
    const invoiceWithJob = {
      ...existingInvoice,
      job: {
        status: "WAITING_APPROVAL",
        customerApproved: false,
        updatedAt,
        technicianId: "tech-1",
        requestId: "request-1",
      },
    };
    mocks.invoiceFindUnique
      .mockResolvedValueOnce(invoiceWithJob)
      .mockResolvedValueOnce({ ...invoiceWithJob, job: { ...invoiceWithJob.job, customerApproved: true }, payment: null });

    const response = await patchInvoice(patchRequest({ customerApproved: true }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.transition).toHaveBeenCalledWith(expect.any(Object), {
      jobId: "job-1",
      requestId: "request-1",
      technicianId: "tech-1",
      actorRole: "CUSTOMER",
      actorTechnicianId: null,
      currentStatus: "WAITING_APPROVAL",
      expectedUpdatedAt: updatedAt,
      nextStatus: "WAITING_APPROVAL",
      updates: { customerApproved: true },
    });
    expect(mocks.jobUpdateMany).not.toHaveBeenCalled();
  });

  it("blocks customer approval when the job has legacy prepayment evidence", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      job: {
        prepayPaid: true,
        status: "WAITING_APPROVAL",
        customerApproved: false,
        updatedAt: new Date("2026-11-07T10:00:00.000Z"),
        technicianId: "tech-1",
        requestId: "request-1",
      },
    });

    const response = await patchInvoice(patchRequest({ customerApproved: true }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: "JOB_PREPAY_MARKER_PRESENT",
    });
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it("blocks customer approval when orphan legacy wallet evidence exists without the job marker", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.walletTransactionFindUnique.mockResolvedValueOnce({ id: "orphan-prepay-row" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      job: {
        prepayPaid: false,
        status: "WAITING_APPROVAL",
        customerApproved: false,
        updatedAt: new Date("2026-11-07T10:00:00.000Z"),
        technicianId: "tech-1",
        requestId: "request-1",
      },
    });

    const response = await patchInvoice(patchRequest({ customerApproved: true }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: "ORPHAN_LEGACY_PREPAY_RECORDS",
    });
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it("rejects customer approval for an unverified invoice without writing the job", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      financialUnitStatus: "UNVERIFIED",
      job: {
        status: "WAITING_APPROVAL",
        customerApproved: false,
        updatedAt: new Date("2026-11-07T10:00:00.000Z"),
        technicianId: "tech-1",
        requestId: "request-1",
      },
    });

    const response = await patchInvoice(patchRequest({ customerApproved: true }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.transition).not.toHaveBeenCalled();
    expect(mocks.jobUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects CANCELLED because it is not a supported InvoiceStatus", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce({ ...existingInvoice, status: "SENT" });

    const response = await patchInvoice(patchRequest({ status: "CANCELLED" }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(403);
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdateMany).not.toHaveBeenCalled();
  });

  it("cannot cancel a PAID invoice", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce({ ...existingInvoice, status: "PAID" });

    const response = await patchInvoice(patchRequest({ status: "CANCELLED" }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(403);
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdateMany).not.toHaveBeenCalled();
  });

  it("uses compare-and-set for DRAFT to SENT and returns 409 on a lost race", async () => {
    mocks.invoiceFindUnique.mockResolvedValueOnce({ ...existingInvoice, status: "DRAFT" });
    mocks.invoiceUpdateMany.mockResolvedValueOnce({ count: 0 });

    const response = await patchInvoice(patchRequest({ status: "SENT" }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.invoiceUpdateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", status: "DRAFT" },
      data: { status: "SENT" },
    });
  });

  it("commits the supported DRAFT to SENT transition once", async () => {
    mocks.invoiceFindUnique
      .mockResolvedValueOnce({ ...existingInvoice, status: "DRAFT" })
      .mockResolvedValueOnce({ ...existingInvoice, status: "SENT" });

    const response = await patchInvoice(patchRequest({ status: "SENT" }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.invoiceUpdateMany).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({ status: "SENT" });
  });
});


describe("GET /api/invoices financial provenance", () => {
  it("does not display a gross invoice as payable when legacy prepayment evidence exists", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      job: { id: "job-1", prepayPaid: true },
    });

    const response = await getInvoice(new Request("https://mekanix.test/api/invoices?jobId=job-1"));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PREPAY_RECONCILIATION_REQUIRED" });
  });

  it("quarantines claimed verified invoice trees with fractional or negative amounts", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      financialUnitStatus: "VERIFIED_IRR",
      currency: "IRR",
      laborTotal: 100,
      partsTotal: 0,
      subtotal: 100,
      total: 100.5,
      payment: {
        id: "payment-invalid",
        financialUnitStatus: "VERIFIED_IRR",
        currency: "IRR",
        amount: 100.5,
      },
      job: {
        id: "job-invalid",
        financialUnitStatus: "VERIFIED_IRR",
        travelFee: -1,
        technician: {
          id: "tech-invalid",
          financialUnitStatus: "VERIFIED_IRR",
          hourlyRate: -1,
          travelFeeBase: 0,
          inspectionFee: 0,
          inspectionFeeHeavy: 0,
        },
        parts: [{
          id: "part-invalid",
          financialUnitStatus: "VERIFIED_IRR",
          unitPrice: -1,
        }],
      },
    });

    const response = await getInvoice(new Request("https://mekanix.test/api/invoices?jobId=job-1"));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      financialUnitStatus: "QUARANTINED",
      total: null,
      payment: { financialUnitStatus: "QUARANTINED", amount: null },
      job: {
        financialUnitStatus: "QUARANTINED",
        travelFee: null,
        technician: { financialUnitStatus: "QUARANTINED", hourlyRate: null },
        parts: [{ financialUnitStatus: "QUARANTINED", unitPrice: null }],
      },
    });
  });

  it("masks unverified invoice, payment, job, technician, and part amounts", async () => {
    mocks.auth.mockResolvedValue({ userId: "customer-1", role: "CUSTOMER" });
    mocks.invoiceFindUnique.mockResolvedValueOnce({
      ...existingInvoice,
      financialUnitStatus: "UNVERIFIED",
      laborTotal: 8000,
      partsTotal: 2000,
      subtotal: 10000,
      total: 10000,
      payment: {
        id: "payment-1",
        financialUnitStatus: "UNVERIFIED",
        currency: "IRR",
        amount: 10000,
      },
      job: {
        id: "job-1",
        financialUnitStatus: "UNVERIFIED",
        travelFee: 500,
        technician: {
          id: "tech-1",
          financialUnitStatus: "UNVERIFIED",
          hourlyRate: 300,
        },
        parts: [{
          id: "part-1",
          financialUnitStatus: "UNVERIFIED",
          unitPrice: 2000,
        }],
      },
    });

    const response = await getInvoice(new Request(
      "https://mekanix.test/api/invoices?jobId=job-1",
    ));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      financialUnitStatus: "UNVERIFIED",
      laborTotal: null,
      partsTotal: null,
      total: null,
      payment: { amount: null, financialUnitStatus: "UNVERIFIED" },
      job: {
        travelFee: null,
        technician: { hourlyRate: null },
        parts: [{ unitPrice: null }],
      },
    });
    expect(mocks.participant).toHaveBeenCalledWith(expect.any(Object), "job-1");
  });
});


describe("PATCH /api/invoices/[id] customer approval role boundary", () => {
  it("rejects ADMIN approval because only the owning customer may approve", async () => {
    mocks.auth.mockResolvedValue({ userId: "admin-user-1", role: "ADMIN" });
    const invoiceWithJob = {
      ...existingInvoice,
      job: {
        status: "WAITING_APPROVAL",
        customerApproved: false,
        updatedAt: new Date("2026-11-07T10:00:00.000Z"),
        technicianId: "tech-1",
        requestId: "request-1",
      },
    };
    mocks.invoiceFindUnique.mockResolvedValueOnce(invoiceWithJob);
    const response = await patchInvoice(patchRequest({ customerApproved: true }), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(response.status).toBe(403);
    expect(mocks.transition).not.toHaveBeenCalled();
    expect(mocks.jobUpdateMany).not.toHaveBeenCalled();
  });
});
