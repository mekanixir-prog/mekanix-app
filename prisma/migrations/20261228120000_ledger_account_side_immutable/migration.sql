-- Account normal-side is part of the approved chart identity and cannot drift.
CREATE TRIGGER "LedgerAccount_normalSide_immutable"
BEFORE UPDATE OF "normalSide" ON "LedgerAccount"
WHEN NEW."normalSide" <> OLD."normalSide"
BEGIN SELECT RAISE(ABORT, 'LEDGER_ACCOUNT_NORMAL_SIDE_IMMUTABLE'); END;
