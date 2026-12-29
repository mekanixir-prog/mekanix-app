CREATE TABLE "FinancialOutboxConsumerReceipt" (
  "id" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "consumerName" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FinancialOutboxConsumerReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FinancialOutboxConsumerReceipt_event_consumer_key" UNIQUE ("eventKey","consumerName"),
  CONSTRAINT "FinancialOutboxConsumerReceipt_digest_check" CHECK (length("payloadDigest") = 64),
  CONSTRAINT "FinancialOutboxConsumerReceipt_event_fkey"
    FOREIGN KEY ("eventKey") REFERENCES "LedgerOutboxEvent"("eventKey") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "FinancialOutboxConsumerReceipt_consumer_processed_idx"
  ON "FinancialOutboxConsumerReceipt"("consumerName","processedAt");
CREATE OR REPLACE FUNCTION reject_financial_outbox_consumer_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_OUTBOX_CONSUMER_RECEIPT_IMMUTABLE';
END;
$$;
CREATE TRIGGER "FinancialOutboxConsumerReceipt_immutable"
BEFORE UPDATE OR DELETE ON "FinancialOutboxConsumerReceipt"
FOR EACH ROW EXECUTE FUNCTION reject_financial_outbox_consumer_receipt_mutation();
