CREATE TABLE "FinancialOutboxConsumerReceipt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "eventKey" TEXT NOT NULL,
  "consumerName" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL CHECK (length("payloadDigest") = 64),
  "processedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("eventKey","consumerName"),
  FOREIGN KEY ("eventKey") REFERENCES "LedgerOutboxEvent"("eventKey") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "FinancialOutboxConsumerReceipt_consumer_processed_idx"
  ON "FinancialOutboxConsumerReceipt"("consumerName","processedAt");
CREATE TRIGGER "FinancialOutboxConsumerReceipt_immutable_update"
BEFORE UPDATE ON "FinancialOutboxConsumerReceipt"
BEGIN SELECT RAISE(ABORT, 'FINANCIAL_OUTBOX_CONSUMER_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER "FinancialOutboxConsumerReceipt_immutable_delete"
BEFORE DELETE ON "FinancialOutboxConsumerReceipt"
BEGIN SELECT RAISE(ABORT, 'FINANCIAL_OUTBOX_CONSUMER_RECEIPT_IMMUTABLE'); END;
