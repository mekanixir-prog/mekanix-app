-- Isolated table for the PrismaD1 adapter BigInt integration test.
-- Never applied to the application schema or any remote database.
CREATE TABLE IF NOT EXISTS "PrismaD1BigIntProbe" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "amountIrr" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL UNIQUE
);
