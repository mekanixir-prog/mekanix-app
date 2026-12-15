-- Minimal test-owned parent tables required by the additive financial migration.
-- This fixture is applied only to Wrangler local D1, never to an application DB.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS "Customer" ("id" TEXT NOT NULL PRIMARY KEY);
CREATE TABLE IF NOT EXISTS "Invoice" ("id" TEXT NOT NULL PRIMARY KEY);
CREATE TABLE IF NOT EXISTS "PaymentGatewayLog" ("id" TEXT NOT NULL PRIMARY KEY);
