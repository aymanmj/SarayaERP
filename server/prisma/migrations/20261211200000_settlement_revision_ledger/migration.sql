BEGIN;
ALTER TABLE "NationalSettlementCorrection" DROP CONSTRAINT "NationalSettlementCorrection_batchId_key",
  ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision>0),
  ADD COLUMN "previousCorrectionNumber" TEXT,
  ADD UNIQUE ("batchId",revision);
ALTER TABLE "NationalSettlementReview" DROP CONSTRAINT "NationalSettlementReview_action_check",
  ADD CHECK (action IN ('ESCALATE','RETURN','LINK_REFERENCE','APPLY_CORRECTION','POST_CLOSING')),
  ADD COLUMN "reversalEntryId" INTEGER UNIQUE REFERENCES "AccountingEntry"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "replacementEntryId" INTEGER UNIQUE REFERENCES "AccountingEntry"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CHECK ((action='POST_CLOSING')=("reversalEntryId" IS NOT NULL) AND (action='POST_CLOSING')=("replacementEntryId" IS NOT NULL));
CREATE TABLE "SettlementResultDelivery" (
  "reviewId" INTEGER PRIMARY KEY REFERENCES "NationalSettlementReview"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMP(3)
);
CREATE INDEX "SettlementResultDelivery_deliveredAt_nextAttemptAt_idx" ON "SettlementResultDelivery" ("deliveredAt","nextAttemptAt");
INSERT INTO "SettlementResultDelivery" ("reviewId") SELECT id FROM "NationalSettlementReview"
 WHERE "correctionId" IS NOT NULL AND action IN ('RETURN','APPLY_CORRECTION');

CREATE OR REPLACE FUNCTION guard_national_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior "NationalSettlementCorrection"%ROWTYPE; active "NationalSettlementReceipt"%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Immutable correction' USING ERRCODE='23514'; END IF;
  SELECT * INTO active FROM "NationalSettlementReceipt" WHERE "batchId"=NEW."batchId" FOR UPDATE;
  SELECT * INTO prior FROM "NationalSettlementCorrection" WHERE "batchId"=NEW."batchId" ORDER BY revision DESC LIMIT 1;
  IF NEW.revision<>COALESCE(prior.revision,0)+1 OR NEW."previousCorrectionNumber" IS DISTINCT FROM prior."correctionNumber"
     OR active."deliveryId"=NEW."deliveryId" THEN RAISE EXCEPTION 'Stale revision' USING ERRCODE='23514'; END IF;
  SELECT c."grossAmount",c."feeAmount",c."netAmount" INTO active."grossAmount",active."feeAmount",active."netAmount"
    FROM "NationalSettlementReview" v JOIN "NationalSettlementCorrection" c ON c.id=v."correctionId"
    WHERE v."batchId"=NEW."batchId" AND v.action='POST_CLOSING' ORDER BY v.id DESC LIMIT 1;
  IF NOT FOUND THEN SELECT * INTO active FROM "NationalSettlementReceipt" WHERE "batchId"=NEW."batchId"; END IF;
  IF (active."grossAmount",active."feeAmount",active."netAmount") IS DISTINCT FROM (NEW."originalGross",NEW."originalFee",NEW."originalNet")
    THEN RAISE EXCEPTION 'Incorrect correction baseline' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_national_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior "NationalSettlementReview"%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'National settlement review history is immutable' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM "NationalSettlementReceipt" r
    JOIN "ClaimBatch" b ON b.id = r."batchId"
    JOIN "User" u ON u.id = NEW."actorId" AND u."hospitalId" = b."hospitalId"
    WHERE r."batchId" = NEW."batchId" AND r.status = 'DISCREPANCY'
    FOR UPDATE OF r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid national review context' USING ERRCODE = '23514'; END IF;
  SELECT * INTO prior FROM "NationalSettlementReview" WHERE "batchId" = NEW."batchId" ORDER BY id DESC LIMIT 1;
  IF NEW."correctionId" IS DISTINCT FROM (SELECT id FROM "NationalSettlementCorrection" WHERE "batchId"=NEW."batchId" ORDER BY revision DESC LIMIT 1)
    OR (NEW.action='LINK_REFERENCE' AND NEW."correctionId" IS NOT NULL)
    OR (NEW.action IN ('APPLY_CORRECTION','POST_CLOSING') AND NEW."correctionId" IS NULL)
    OR NEW."previousId" <> COALESCE(prior.id,0)
    OR (NEW.action = 'ESCALATE' AND prior."correctionId" IS NOT DISTINCT FROM NEW."correctionId" AND COALESCE(prior.action,'RETURN') <> 'RETURN')
    OR (NEW.action <> 'ESCALATE' AND (prior."correctionId" IS DISTINCT FROM NEW."correctionId" OR prior.action IS DISTINCT FROM 'ESCALATE' OR prior."actorId" = NEW."actorId")) THEN
    RAISE EXCEPTION 'Invalid national review transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.action='POST_CLOSING' THEN
    PERFORM 1 FROM "ClaimBatch" b
      JOIN "ERATransaction" e ON e.id=b."eraTransactionId" AND e.status='RECONCILED' AND e."hospitalId"=b."hospitalId"
      JOIN "NationalSettlementCorrection" c ON c.id=NEW."correctionId" AND c."grossAmount"=e."totalPaid"
      JOIN "GatewayClearingFeeEntry" f ON f."claimBatchId"=b.id AND f.status='SETTLED'
      JOIN "AccountingEntry" r ON r.id=NEW."reversalEntryId" AND r."hospitalId"=b."hospitalId" AND r."createdById"=NEW."actorId"
      JOIN "AccountingEntry" a ON a.id=NEW."replacementEntryId" AND a."hospitalId"=b."hospitalId" AND a."createdById"=NEW."actorId"
      WHERE b.id=NEW."batchId" AND r."postingKey"=concat('gateway-clearing-fee:reverse:',c.id)
        AND a."postingKey"=concat('gateway-clearing-fee:replace:',c.id)
        AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId" IN (r.id,a.id))=4
        AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=r.id AND "accountId"=f."expenseAccountId" AND credit=c."originalFee" AND debit=0)
        AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=r.id AND "accountId"=f."payableAccountId" AND debit=c."originalFee" AND credit=0)
        AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=a.id AND "accountId"=f."expenseAccountId" AND debit=c."feeAmount" AND credit=0)
        AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=a.id AND "accountId"=f."payableAccountId" AND credit=c."feeAmount" AND debit=0);
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid correction journals' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_national_amounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='LINKED' AND OLD.status='DISCREPANCY' AND
    (OLD."grossAmount",OLD."feeAmount",OLD."netAmount")=(NEW."grossAmount",NEW."feeAmount",NEW."netAmount")
    AND EXISTS (SELECT 1 FROM "NationalSettlementReview" v WHERE v."batchId"=OLD."batchId" AND v.action='POST_CLOSING'
      AND v."correctionId"=(SELECT id FROM "NationalSettlementCorrection" WHERE "batchId"=OLD."batchId" ORDER BY revision DESC LIMIT 1))
    THEN RETURN NEW; END IF;
  IF (OLD."grossAmount",OLD."feeAmount",OLD."netAmount") IS DISTINCT FROM (NEW."grossAmount",NEW."feeAmount",NEW."netAmount")
     OR (NEW.status='LINKED' AND EXISTS (SELECT 1 FROM "NationalSettlementCorrection" WHERE "batchId"=OLD."batchId")) THEN
    PERFORM 1 FROM "NationalSettlementCorrection" c
      JOIN "NationalSettlementReview" v ON v."correctionId"=c.id AND v.action='APPLY_CORRECTION'
      JOIN "ClaimBatch" b ON b.id=c."batchId"
      JOIN "ERATransaction" e ON e.id=b."eraTransactionId" AND e.status='PROCESSING' AND e."totalPaid"=c."grossAmount"
      JOIN "BankStatementLine" l ON l.id=v."bankLineId" AND l."hospitalId"=b."hospitalId"
        AND l.direction='CREDIT' AND l.status='UNMATCHED' AND l.amount=c."netAmount" AND l."bankReference"=OLD."bankReference"
      WHERE c.id=(SELECT id FROM "NationalSettlementCorrection" WHERE "batchId"=OLD."batchId" ORDER BY revision DESC LIMIT 1)
        AND c."batchId"=OLD."batchId" AND OLD.status='DISCREPANCY' AND NEW.status='LINKED'
        AND (c."grossAmount",c."feeAmount",c."netAmount")=(NEW."grossAmount",NEW."feeAmount",NEW."netAmount");
    IF NOT FOUND THEN RAISE EXCEPTION 'Unapproved settlement correction' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION prevent_correction_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sourceModule"='JOURNAL_REVERSAL' AND EXISTS (
    SELECT 1 FROM "AccountingEntry" WHERE id=NEW."sourceId" AND "postingKey" LIKE 'gateway-clearing-fee:%'
  ) THEN RAISE EXCEPTION 'Use a new correction' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prevent_correction_reversal BEFORE INSERT ON "AccountingEntry"
  FOR EACH ROW EXECUTE FUNCTION prevent_correction_reversal();
COMMIT;
