BEGIN;
ALTER TABLE "BankStatementLine"
  ADD COLUMN "matchedRefundId" INTEGER REFERENCES "ClaimReceiptRefund"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "BankStatementLine_match_fields_check";
CREATE UNIQUE INDEX "BankStatementLine_matchedRefundId_key" ON "BankStatementLine" ("matchedRefundId");
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_match_fields_check" CHECK (
  (status = 'UNMATCHED' AND num_nonnulls("matchRequestKey","matchedById","matchedAt","matchedEraId","matchedFeeEntryId","matchedRefundId") = 0)
  OR (status = 'MATCHED' AND "matchRequestKey" IS NOT NULL AND "matchedById" IS NOT NULL AND "matchedAt" IS NOT NULL
    AND num_nonnulls("matchedEraId","matchedFeeEntryId","matchedRefundId") = 1
    AND (("matchedEraId" IS NOT NULL AND direction = 'CREDIT') OR ("matchedEraId" IS NULL AND direction = 'DEBIT')))
);
CREATE FUNCTION verify_batch_refund_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ClaimReceiptRefund" f
    JOIN "ClaimReceipt" r ON r.id = f."receiptId" AND r."hospitalId" = f."hospitalId"
    JOIN "Claim" c ON c.id = r."claimId" AND c."hospitalId" = f."hospitalId"
    JOIN "ClaimBatch" b ON b.id = c."batchId" AND b."hospitalId" = c."hospitalId"
    JOIN "ERALineItem" i ON i."receiptId" = r.id AND i."claimId" = c.id AND i."eraId" = b."eraTransactionId"
    JOIN "ERATransaction" e ON e.id = i."eraId" AND e."hospitalId" = c."hospitalId" AND e.status = 'RECONCILED'
    JOIN "BankStatementLine" l ON l."matchedRefundId" = f.id AND l."hospitalId" = f."hospitalId"
    WHERE f.id = NEW."matchedRefundId" AND f.status = 'POSTED' AND b.status = 'CLOSED'
      AND l.amount = f.amount AND l."matchedById" = f."reviewedById"
      AND l."bankReference" = upper(f."bankReference") AND l.direction = 'DEBIT'
  ) THEN RAISE EXCEPTION 'Refund debit must match posted batch receipt refund' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER verify_batch_refund_match AFTER UPDATE ON "BankStatementLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."matchedRefundId" IS NOT NULL)
  EXECUTE FUNCTION verify_batch_refund_match();

CREATE FUNCTION require_batch_refund_debit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ClaimReceipt" r JOIN "Claim" c ON c.id = r."claimId"
             WHERE r.id = NEW."receiptId" AND c."batchId" IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM "BankStatementLine" WHERE "matchedRefundId" = NEW.id) THEN
    RAISE EXCEPTION 'Batch refund requires a matching debit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER require_batch_refund_debit AFTER UPDATE ON "ClaimReceiptRefund"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'POSTED')
  EXECUTE FUNCTION require_batch_refund_debit();
COMMIT;
