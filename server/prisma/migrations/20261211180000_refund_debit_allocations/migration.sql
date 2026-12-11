BEGIN;
-- Move the existing link without changing historical amounts or journals.
LOCK TABLE "BankStatementLine", "ClaimReceiptRefund" IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER verify_batch_refund_match ON "BankStatementLine";
DROP TRIGGER require_batch_refund_debit ON "ClaimReceiptRefund";
DROP FUNCTION verify_batch_refund_match();
DROP FUNCTION require_batch_refund_debit();
ALTER TABLE "ClaimReceiptRefund" ADD COLUMN "bankLineId" INTEGER;
ALTER TABLE "ClaimReceiptRefund" DISABLE TRIGGER claim_receipt_refund_guard;
ALTER TABLE "ClaimReceiptRefund" DISABLE TRIGGER verify_posted_claim_refund;
UPDATE "ClaimReceiptRefund" f SET "bankLineId"=l.id FROM "BankStatementLine" l
  WHERE l."matchedRefundId"=f.id;
ALTER TABLE "ClaimReceiptRefund" ENABLE TRIGGER verify_posted_claim_refund;
ALTER TABLE "ClaimReceiptRefund" ENABLE TRIGGER claim_receipt_refund_guard;
ALTER TABLE "ClaimReceiptRefund"
  ADD CONSTRAINT "ClaimReceiptRefund_bankLineId_fkey" FOREIGN KEY ("bankLineId")
    REFERENCES "BankStatementLine"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT refund_bank_line_posted CHECK ("bankLineId" IS NULL OR status='POSTED');
DROP INDEX "ClaimReceiptRefund_hospitalId_bankReference_key";
CREATE UNIQUE INDEX "ClaimReceiptRefund_bankLineId_receiptId_key" ON "ClaimReceiptRefund" ("bankLineId","receiptId");
CREATE INDEX "ClaimReceiptRefund_hospitalId_bankReference_idx" ON "ClaimReceiptRefund" ("hospitalId","bankReference");
CREATE UNIQUE INDEX refund_unallocated_reference ON "ClaimReceiptRefund" ("hospitalId",upper("bankReference")) WHERE "bankLineId" IS NULL;
CREATE UNIQUE INDEX refund_debit_reference ON "BankStatementLine" ("hospitalId",upper("bankReference"))
  WHERE status='MATCHED' AND direction='DEBIT' AND "matchedFeeEntryId" IS NULL;
ALTER TABLE "BankStatementLine" DROP CONSTRAINT "BankStatementLine_match_fields_check", DROP COLUMN "matchedRefundId";
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_match_fields_check" CHECK (
  (status='UNMATCHED' AND num_nonnulls("matchRequestKey","matchedById","matchedAt","matchedEraId","matchedFeeEntryId")=0)
  OR (status='MATCHED' AND "matchRequestKey" IS NOT NULL AND "matchedById" IS NOT NULL AND "matchedAt" IS NOT NULL
    AND ((direction='CREDIT' AND "matchedEraId" IS NOT NULL AND "matchedFeeEntryId" IS NULL)
      OR (direction='DEBIT' AND "matchedEraId" IS NULL)))
);

CREATE OR REPLACE FUNCTION guard_clearing_statement_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posted NUMERIC;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."bankAccountId",NEW."ledgerAccountId")
     IS DISTINCT FROM (OLD."bankAccountId",OLD."ledgerAccountId") THEN
    RAISE EXCEPTION 'Statement account is immutable' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "BankAccount" b
    JOIN "Account" a ON a.id=b."accountId" AND a."hospitalId"=b."hospitalId"
    JOIN "Currency" c ON c.id=b."currencyId" AND c."hospitalId"=b."hospitalId"
    WHERE b.id=NEW."bankAccountId" AND b."hospitalId"=NEW."hospitalId"
      AND b."accountId"=NEW."ledgerAccountId" AND b."accountNumber"=NEW."accountNumber"
      AND b."isActive" AND a."isActive" AND a.type='ASSET'
      AND c."isActive" AND c.code='LYD' AND c."decimalPlaces"=3
    FOR SHARE OF b,a,c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid clearing bank account' USING ERRCODE='23514';
  END IF;
  IF NEW.status = 'MATCHED' THEN
    -- Ordinary ERA receipts debit the bank separately. A net remittance
    -- debits the bank once in the withheld fee settlement instead.
    SELECT sum(CASE WHEN NEW.direction='CREDIT' THEN l.debit-l.credit ELSE l.credit-l.debit END)
      INTO posted FROM "AccountingEntryLine" l JOIN "AccountingEntry" e ON e.id=l."entryId"
      WHERE e."hospitalId"=NEW."hospitalId" AND l."accountId"=NEW."ledgerAccountId"
        AND (
          e.id IN (SELECT "postingEntryId" FROM "ClaimReceiptRefund" WHERE "bankLineId"=NEW.id)
          OR e.id IN (SELECT "settlementEntryId" FROM "GatewayClearingFeeEntry"
            WHERE id=NEW."matchedFeeEntryId" OR ("eraTransactionId"=NEW."matchedEraId" AND "settlementRequestKey" LIKE 'withheld:%'))
          OR e."postingKey" IN (SELECT concat('claim-receipt:',NEW."hospitalId",':',i."receiptId")
            FROM "ERALineItem" i WHERE i."eraId"=NEW."matchedEraId" AND i."receiptId" IS NOT NULL)
        );
    IF posted IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'Bank match differs from posted ledger balance' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION check_refund_debit_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total numeric; providers integer; valid boolean;
BEGIN
  SELECT sum(f.amount), count(DISTINCT b."providerId"),
    bool_and(COALESCE(f.status='POSTED' AND f."hospitalId"=NEW."hospitalId"
      AND f."reviewedById"=NEW."matchedById" AND upper(f."bankReference")=NEW."bankReference"
      AND b.status='CLOSED' AND e.status='RECONCILED' AND i.id IS NOT NULL
      AND (SELECT sum(l.credit-l.debit) FROM "AccountingEntryLine" l
           WHERE l."entryId"=f."postingEntryId" AND l."accountId"=NEW."ledgerAccountId")=f.amount, false))
    INTO total,providers,valid
    FROM "ClaimReceiptRefund" f
    LEFT JOIN "ClaimReceipt" r ON r.id=f."receiptId" AND r."hospitalId"=f."hospitalId"
    LEFT JOIN "Claim" c ON c.id=r."claimId" AND c."hospitalId"=f."hospitalId"
    LEFT JOIN "ClaimBatch" b ON b.id=c."batchId" AND b."hospitalId"=c."hospitalId"
    LEFT JOIN "ERALineItem" i ON i."receiptId"=r.id AND i."claimId"=c.id AND i."eraId"=b."eraTransactionId"
    LEFT JOIN "ERATransaction" e ON e.id=i."eraId" AND e."hospitalId"=c."hospitalId"
    WHERE f."bankLineId"=NEW.id;
  IF NEW.status='MATCHED' AND NEW.direction='DEBIT' AND NEW."matchedFeeEntryId" IS NULL THEN
    IF valid IS NOT TRUE OR providers<>1 OR total IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'Invalid refund allocations or debit total' USING ERRCODE='23514';
    END IF;
  ELSIF total IS NOT NULL THEN
    RAISE EXCEPTION 'Refund allocations require a dedicated debit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_refund_debit_allocations BEFORE UPDATE ON "BankStatementLine"
FOR EACH ROW EXECUTE FUNCTION check_refund_debit_allocations();

CREATE FUNCTION reserve_refund_debit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."bankLineId" IS NOT NULL THEN
    PERFORM 1 FROM "BankStatementLine" WHERE id=NEW."bankLineId" AND "hospitalId"=NEW."hospitalId"
      AND status='UNMATCHED' AND direction='DEBIT' AND "bankReference"=upper(NEW."bankReference") FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Refund debit unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reserve_refund_debit BEFORE UPDATE ON "ClaimReceiptRefund"
FOR EACH ROW EXECUTE FUNCTION reserve_refund_debit();

CREATE FUNCTION require_batch_refund_debit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ClaimReceipt" r JOIN "Claim" c ON c.id=r."claimId"
      WHERE r.id=NEW."receiptId" AND c."batchId" IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM "BankStatementLine" WHERE id=NEW."bankLineId" AND status='MATCHED'
      AND direction='DEBIT' AND "matchedFeeEntryId" IS NULL) THEN
    RAISE EXCEPTION 'Batch refund requires a matching debit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER require_batch_refund_debit AFTER UPDATE ON "ClaimReceiptRefund"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='POSTED')
  EXECUTE FUNCTION require_batch_refund_debit();
COMMIT;
