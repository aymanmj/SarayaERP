BEGIN;

DO $$
DECLARE
  con_name TEXT;
BEGIN
  FOR con_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = '"NationalSettlementReview"'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%reversalEntryId%'
      AND pg_get_constraintdef(oid) LIKE '%replacementEntryId%'
  LOOP
    EXECUTE format('ALTER TABLE "NationalSettlementReview" DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE "NationalSettlementReview"
  ADD CONSTRAINT "NationalSettlementReview_post_closing_entries_check"
  CHECK (
    (action <> 'POST_CLOSING' AND "reversalEntryId" IS NULL AND "replacementEntryId" IS NULL)
    OR (action = 'POST_CLOSING' AND ("reversalEntryId" IS NOT NULL OR "replacementEntryId" IS NOT NULL))
  );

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
      WHERE b.id=NEW."batchId"
        AND c."feeAmount" <> c."originalFee"
        AND (c."originalFee" > 0) = (NEW."reversalEntryId" IS NOT NULL)
        AND (c."feeAmount" > 0) = (NEW."replacementEntryId" IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM "OperatorFeeNote" n
          WHERE n."hospitalId" = b."hospitalId"
            AND n."batchId" = b.id
            AND n."postingEntryId" IS NULL
            AND n.resolution IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM "OperatorFeeOperation" o
          WHERE o."approvedAt" IS NULL
            AND (
              EXISTS (
                SELECT 1 FROM "OperatorFeeNote" n
                WHERE n.id = o."noteId" AND n."hospitalId" = b."hospitalId" AND n."batchId" = b.id
              )
              OR EXISTS (
                SELECT 1 FROM "OperatorFeeOffsetMember" m
                JOIN "OperatorFeeNote" n ON n.id = m."noteId"
                WHERE m."operationId" = o.id AND n."hospitalId" = b."hospitalId" AND n."batchId" = b.id
              )
            )
        )
        AND (
          c."originalFee" = 0
          OR EXISTS (
            SELECT 1 FROM "AccountingEntry" r
            WHERE r.id = NEW."reversalEntryId"
              AND r."hospitalId" = b."hospitalId"
              AND r."createdById" = NEW."actorId"
              AND r."postingKey" = concat('gateway-clearing-fee:reverse:', c.id)
              AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId" = r.id) = 2
              AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId" = r.id AND "accountId" = f."expenseAccountId" AND credit = c."originalFee" AND debit = 0)
              AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId" = r.id AND "accountId" = f."payableAccountId" AND debit = c."originalFee" AND credit = 0)
          )
        )
        AND (
          c."feeAmount" = 0
          OR EXISTS (
            SELECT 1 FROM "AccountingEntry" a
            WHERE a.id = NEW."replacementEntryId"
              AND a."hospitalId" = b."hospitalId"
              AND a."createdById" = NEW."actorId"
              AND a."postingKey" = concat('gateway-clearing-fee:replace:', c.id)
              AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId" = a.id) = 2
              AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId" = a.id AND "accountId" = f."expenseAccountId" AND debit = c."feeAmount" AND credit = 0)
              AND EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId" = a.id AND "accountId" = f."payableAccountId" AND credit = c."feeAmount" AND debit = 0)
          )
        );
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid correction journals' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

COMMIT;
