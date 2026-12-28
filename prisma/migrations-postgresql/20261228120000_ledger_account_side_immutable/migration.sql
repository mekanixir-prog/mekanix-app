-- Account normal-side is part of the approved chart identity and cannot drift.
CREATE OR REPLACE FUNCTION protect_ledger_account_normal_side() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."normalSide" IS DISTINCT FROM OLD."normalSide" THEN
    RAISE EXCEPTION 'LEDGER_ACCOUNT_NORMAL_SIDE_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerAccount_normalSide_immutable"
BEFORE UPDATE OF "normalSide" ON "LedgerAccount"
FOR EACH ROW EXECUTE FUNCTION protect_ledger_account_normal_side();
