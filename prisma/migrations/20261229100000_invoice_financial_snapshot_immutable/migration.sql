-- An issued invoice is the immutable financial source for every later
-- receipt, advance application, gross-settlement and allocation posting.
-- Operational status/notes may still change; priced facts may not.
CREATE TRIGGER "Invoice_financial_snapshot_immutable"
BEFORE UPDATE OF
  "code", "jobId", "laborHours", "laborRate", "laborTotal", "partsTotal",
  "travelFee", "inspectionFee", "emergencyFee", "subtotal", "taxRate",
  "taxTotal", "discount", "total", "currency", "pricingVersion",
  "commercialPolicyVersion", "commercialPolicySnapshot", "financialUnitStatus",
  "createdAt"
ON "Invoice"
WHEN OLD."status" <> 'DRAFT' AND (
  NEW."code" IS NOT OLD."code" OR
  NEW."jobId" IS NOT OLD."jobId" OR
  NEW."laborHours" IS NOT OLD."laborHours" OR
  NEW."laborRate" IS NOT OLD."laborRate" OR
  NEW."laborTotal" IS NOT OLD."laborTotal" OR
  NEW."partsTotal" IS NOT OLD."partsTotal" OR
  NEW."travelFee" IS NOT OLD."travelFee" OR
  NEW."inspectionFee" IS NOT OLD."inspectionFee" OR
  NEW."emergencyFee" IS NOT OLD."emergencyFee" OR
  NEW."subtotal" IS NOT OLD."subtotal" OR
  NEW."taxRate" IS NOT OLD."taxRate" OR
  NEW."taxTotal" IS NOT OLD."taxTotal" OR
  NEW."discount" IS NOT OLD."discount" OR
  NEW."total" IS NOT OLD."total" OR
  NEW."currency" IS NOT OLD."currency" OR
  NEW."pricingVersion" IS NOT OLD."pricingVersion" OR
  NEW."commercialPolicyVersion" IS NOT OLD."commercialPolicyVersion" OR
  NEW."commercialPolicySnapshot" IS NOT OLD."commercialPolicySnapshot" OR
  NEW."financialUnitStatus" IS NOT OLD."financialUnitStatus" OR
  NEW."createdAt" IS NOT OLD."createdAt"
)
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_FINANCIAL_SNAPSHOT_IMMUTABLE');
END;

CREATE TRIGGER "Invoice_financial_snapshot_immutable_delete"
BEFORE DELETE ON "Invoice"
WHEN OLD."status" <> 'DRAFT'
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_FINANCIAL_SNAPSHOT_IMMUTABLE');
END;
