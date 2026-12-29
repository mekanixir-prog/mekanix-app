-- An issued invoice is the immutable financial source for every later
-- receipt, advance application, gross-settlement and allocation posting.
-- Operational status/notes may still change; priced facts may not.
CREATE OR REPLACE FUNCTION protect_invoice_financial_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'DRAFT' AND (
    NEW."code" IS DISTINCT FROM OLD."code"
    OR NEW."jobId" IS DISTINCT FROM OLD."jobId"
    OR NEW."laborHours" IS DISTINCT FROM OLD."laborHours"
    OR NEW."laborRate" IS DISTINCT FROM OLD."laborRate"
    OR NEW."laborTotal" IS DISTINCT FROM OLD."laborTotal"
    OR NEW."partsTotal" IS DISTINCT FROM OLD."partsTotal"
    OR NEW."travelFee" IS DISTINCT FROM OLD."travelFee"
    OR NEW."inspectionFee" IS DISTINCT FROM OLD."inspectionFee"
    OR NEW."emergencyFee" IS DISTINCT FROM OLD."emergencyFee"
    OR NEW."subtotal" IS DISTINCT FROM OLD."subtotal"
    OR NEW."taxRate" IS DISTINCT FROM OLD."taxRate"
    OR NEW."taxTotal" IS DISTINCT FROM OLD."taxTotal"
    OR NEW."discount" IS DISTINCT FROM OLD."discount"
    OR NEW."total" IS DISTINCT FROM OLD."total"
    OR NEW."currency" IS DISTINCT FROM OLD."currency"
    OR NEW."pricingVersion" IS DISTINCT FROM OLD."pricingVersion"
    OR NEW."commercialPolicyVersion" IS DISTINCT FROM OLD."commercialPolicyVersion"
    OR NEW."commercialPolicySnapshot" IS DISTINCT FROM OLD."commercialPolicySnapshot"
    OR NEW."financialUnitStatus" IS DISTINCT FROM OLD."financialUnitStatus"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
  )
  THEN
    RAISE EXCEPTION 'INVOICE_FINANCIAL_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Invoice_financial_snapshot_immutable"
BEFORE UPDATE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION protect_invoice_financial_snapshot();

CREATE OR REPLACE FUNCTION reject_issued_invoice_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'INVOICE_FINANCIAL_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "Invoice_financial_snapshot_immutable_delete"
BEFORE DELETE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION reject_issued_invoice_delete();
