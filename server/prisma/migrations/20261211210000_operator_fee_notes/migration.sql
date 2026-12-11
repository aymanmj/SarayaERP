BEGIN;
CREATE TABLE "OperatorFeeNote" (
  id SERIAL PRIMARY KEY,
  "hospitalId" INTEGER NOT NULL REFERENCES "Hospital"(id),
  "batchId" INTEGER NOT NULL REFERENCES "NationalSettlementReceipt"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "reviewId" INTEGER NOT NULL REFERENCES "NationalSettlementReview"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('CREDIT_NOTE','DEBIT_NOTE')),
  reference TEXT NOT NULL CHECK (reference=upper(btrim(reference)) AND length(reference) BETWEEN 3 AND 100),
  "bankReference" TEXT NOT NULL CHECK ("bankReference"=upper(btrim("bankReference")) AND length("bankReference") BETWEEN 5 AND 120),
  amount DECIMAL(18,3) NOT NULL CHECK (amount>0),
  "requestId" TEXT NOT NULL,
  "recordedById" INTEGER NOT NULL REFERENCES "User"(id),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "postingEntryId" INTEGER UNIQUE REFERENCES "AccountingEntry"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE ("hospitalId",kind,reference),
  UNIQUE ("batchId","requestId")
);
CREATE INDEX "OperatorFeeNote_batchId_id_idx" ON "OperatorFeeNote" ("batchId",id);
ALTER TABLE "BankStatementLine" ADD COLUMN "matchedOperatorNoteId" INTEGER UNIQUE
  REFERENCES "OperatorFeeNote"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
DROP INDEX refund_debit_reference;
CREATE UNIQUE INDEX refund_debit_reference ON "BankStatementLine" ("hospitalId",upper("bankReference"))
  WHERE status='MATCHED' AND direction='DEBIT' AND "matchedFeeEntryId" IS NULL AND "matchedOperatorNoteId" IS NULL;
ALTER TABLE "BankStatementLine" DROP CONSTRAINT "BankStatementLine_match_fields_check",
  ADD CONSTRAINT "BankStatementLine_match_fields_check" CHECK (
    (status='UNMATCHED' AND num_nonnulls("matchRequestKey","matchedById","matchedAt","matchedEraId","matchedFeeEntryId","matchedOperatorNoteId")=0)
    OR (status='MATCHED' AND num_nonnulls("matchRequestKey","matchedById","matchedAt")=3 AND (
      ("matchedOperatorNoteId" IS NOT NULL AND num_nonnulls("matchedEraId","matchedFeeEntryId")=0)
      OR ("matchedOperatorNoteId" IS NULL AND (
        (direction='CREDIT' AND "matchedEraId" IS NOT NULL AND "matchedFeeEntryId" IS NULL)
        OR (direction='DEBIT' AND "matchedEraId" IS NULL)
      ))
    ))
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
          OR e.id IN (SELECT "postingEntryId" FROM "OperatorFeeNote" WHERE id=NEW."matchedOperatorNoteId")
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

CREATE OR REPLACE FUNCTION check_refund_debit_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.status='MATCHED' AND NEW.direction='DEBIT' AND NEW."matchedFeeEntryId" IS NULL AND NEW."matchedOperatorNoteId" IS NULL THEN
    IF valid IS NOT TRUE OR providers<>1 OR total IS DISTINCT FROM NEW.amount THEN
      RAISE EXCEPTION 'Invalid refund allocations or debit total' USING ERRCODE='23514';
    END IF;
  ELSIF total IS NOT NULL THEN
    RAISE EXCEPTION 'Refund allocations require a dedicated debit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;


CREATE FUNCTION check_operator_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance NUMERIC;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND (OLD."postingEntryId" IS NOT NULL OR NEW."postingEntryId" IS NULL
    OR (to_jsonb(OLD)-'postingEntryId') IS DISTINCT FROM (to_jsonb(NEW)-'postingEntryId')) THEN
    RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514';
  ELSIF TG_OP='INSERT' AND NEW."postingEntryId" IS NOT NULL THEN
    RAISE EXCEPTION 'Operator note requires a separate match' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "ClaimBatch" WHERE id=NEW."batchId" AND "hospitalId"=NEW."hospitalId" FOR UPDATE;
  SELECT c."feeAmount"-r."feeAmount"-COALESCE((
    SELECT sum(CASE WHEN n.kind='DEBIT_NOTE' THEN n.amount ELSE -n.amount END)
      FROM "OperatorFeeNote" n WHERE n."batchId"=b.id AND n."postingEntryId" IS NOT NULL
  ),0) INTO balance
    FROM "ClaimBatch" b JOIN "NationalSettlementReceipt" r ON r."batchId"=b.id AND r.status='LINKED'
    JOIN "ERATransaction" e ON e.id=b."eraTransactionId" AND e.status='RECONCILED'
    JOIN "NationalSettlementReview" v ON v.id=NEW."reviewId" AND v."batchId"=b.id AND v.action='POST_CLOSING'
    JOIN "NationalSettlementCorrection" c ON c.id=v."correctionId"
    JOIN "User" u ON u.id=NEW."recordedById" AND u."hospitalId"=b."hospitalId"
    WHERE b.id=NEW."batchId" AND b."hospitalId"=NEW."hospitalId" AND b.status='CLOSED'
      AND NEW."bankReference"<>r."bankReference"
      AND v.id=(SELECT max(id) FROM "NationalSettlementReview" WHERE "batchId"=b.id AND action='POST_CLOSING');
  IF balance IS NULL OR abs(balance)<NEW.amount OR (balance>0)<>(NEW.kind='DEBIT_NOTE') THEN
    RAISE EXCEPTION 'Operator note differs from the outstanding balance' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operator_note_guard BEFORE INSERT OR UPDATE OR DELETE ON "OperatorFeeNote"
  FOR EACH ROW EXECUTE FUNCTION check_operator_note();

CREATE FUNCTION check_operator_note_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."postingEntryId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "BankStatementLine" l
      JOIN "User" u ON u.id=l."matchedById" AND u."hospitalId"=NEW."hospitalId" AND u.id<>NEW."recordedById"
      JOIN "AccountingEntry" e ON e.id=NEW."postingEntryId" AND e."hospitalId"=NEW."hospitalId"
        AND e."createdById"=u.id AND e."postingKey"=concat('gateway-clearing-fee:operator-note:',NEW.id)
      JOIN "GatewayClearingFeeEntry" f ON f."claimBatchId"=NEW."batchId" AND f."hospitalId"=NEW."hospitalId"
      JOIN "AccountingEntryLine" p ON p."entryId"=e.id AND p."accountId"=f."payableAccountId"
      WHERE l."matchedOperatorNoteId"=NEW.id AND l.status='MATCHED' AND l."hospitalId"=NEW."hospitalId"
        AND l."bankReference"=NEW."bankReference" AND l.amount=NEW.amount
        AND ((NEW.kind='DEBIT_NOTE' AND l.direction='DEBIT' AND p.debit=NEW.amount AND p.credit=0)
          OR (NEW.kind='CREDIT_NOTE' AND l.direction='CREDIT' AND p.credit=NEW.amount AND p.debit=0))
        AND l."ledgerAccountId"<>f."payableAccountId"
        AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=e.id)=2
  ) THEN RAISE EXCEPTION 'Operator note requires an independent matched bank line and balanced journal' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER operator_note_match AFTER UPDATE ON "OperatorFeeNote"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_operator_note_match();
COMMIT;
