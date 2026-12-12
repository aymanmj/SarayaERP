BEGIN;
CREATE TABLE "SupplementReversal" (
  "refundId" INTEGER PRIMARY KEY REFERENCES "ClaimReceiptRefund"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "supplementId" TEXT NOT NULL REFERENCES "NationalAppealSupplement"("requestId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "postingKey" TEXT NOT NULL, "matchedById" INTEGER NOT NULL, "matchedAt" TIMESTAMP(3) NOT NULL,
  matches JSONB NOT NULL CHECK (jsonb_typeof(matches)='array' AND jsonb_array_length(matches) BETWEEN 1 AND 50)
);
CREATE INDEX "SupplementReversal_postingKey_idx" ON "SupplementReversal"("postingKey");
CREATE TABLE "SupplementResultDelivery" (
  id TEXT PRIMARY KEY,
  "supplementId" TEXT NOT NULL REFERENCES "NationalAppealSupplement"("requestId") ON DELETE RESTRICT ON UPDATE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence>0),
  action TEXT NOT NULL CHECK (action IN ('MATCHED','REFUNDED','REVERSED')),
  amount DECIMAL(18,3) NOT NULL CHECK(amount>0),
  attempts INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMP(3),
  UNIQUE ("supplementId",sequence)
);
CREATE INDEX "SupplementResultDelivery_deliveredAt_nextAttemptAt_idx" ON "SupplementResultDelivery"("deliveredAt","nextAttemptAt");
-- Include matches posted before result reporting was available.
INSERT INTO "SupplementResultDelivery"(id,"supplementId",sequence,action,amount)
SELECT gen_random_uuid()::text,s."requestId",1,'MATCHED',s.amount
FROM "NationalAppealSupplement" s JOIN "ERATransaction" e ON e.id=s."eraId" AND e.status='RECONCILED';

DROP INDEX "BankStatementLine_matchedEraId_key";
CREATE INDEX "BankStatementLine_matchedEraId_idx" ON "BankStatementLine"("matchedEraId");
CREATE UNIQUE INDEX bank_match_primary ON "BankStatementLine"("matchedEraId")
  WHERE "matchRequestKey" NOT LIKE '%:part:%';

CREATE FUNCTION validate_supplement_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s "NationalAppealSupplement"%ROWTYPE;
BEGIN
  SELECT * INTO s FROM "NationalAppealSupplement" WHERE "eraId"=NEW."matchedEraId";
  IF NOT FOUND THEN
    IF NEW."matchRequestKey" LIKE '%:part:%' THEN RAISE EXCEPTION 'Split restricted to supplements' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "BankStatementLine" l
    JOIN "ERATransaction" e ON e.id=l."matchedEraId"
    JOIN "NationalClaimAppeal" a ON a."requestId"=s."requestId"
    WHERE l."matchedEraId"=s."eraId"
    HAVING count(*) BETWEEN 1 AND 50 AND sum(l.amount)=s.amount AND count(DISTINCT l."bankAccountId")=1
      AND bool_or(l."bankReference"=s."bankReference" AND l."matchRequestKey" NOT LIKE '%:part:%')
      AND bool_and(l."matchedById"=e."reconciledById" AND l."matchedById"<>l."importedById"
        AND l."matchedById"<>a."requestedById" AND e.status='RECONCILED')
  ) THEN RAISE EXCEPTION 'Incomplete supplemental match' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER validate_supplement_group AFTER UPDATE ON "BankStatementLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."matchedEraId" IS NOT NULL)
  EXECUTE FUNCTION validate_supplement_group();

CREATE FUNCTION guard_supplement_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' OR NOT EXISTS (
    SELECT 1 FROM "NationalAppealSupplement" s JOIN "ERATransaction" e ON e.id=s."eraId"
    JOIN "ERALineItem" i ON i."eraId"=e.id
    JOIN "ClaimReceiptRefund" f ON f."receiptId"=i."receiptId" AND f."hospitalId"=e."hospitalId"
    WHERE s."requestId"=NEW."supplementId" AND f.id=NEW."refundId" AND f.amount=s.amount AND f.status='PENDING'
      AND e.status='RECONCILED' AND e."postingRequestKey"=NEW."postingKey"
      AND e."reconciledById"=NEW."matchedById" AND e."reconciledAt"=NEW."matchedAt"
      AND NEW.matches=(SELECT jsonb_agg(jsonb_build_object('id',l.id,'key',l."matchRequestKey",
        'amount',l.amount::text,'reference',l."bankReference",'matchedAt',to_char(l."matchedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY l.id)
        FROM "BankStatementLine" l WHERE l."matchedEraId"=s."eraId")
  ) THEN RAISE EXCEPTION 'Invalid supplemental reversal snapshot' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_supplement_reversal BEFORE INSERT OR UPDATE OR DELETE ON "SupplementReversal"
  FOR EACH ROW EXECUTE FUNCTION guard_supplement_reversal();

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
    IF posted IS DISTINCT FROM COALESCE((SELECT amount FROM "NationalAppealSupplement" WHERE "eraId"=NEW."matchedEraId"), NEW.amount) THEN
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
    LEFT JOIN "ERALineItem" i ON i."receiptId"=r.id AND i."claimId"=c.id AND (i."eraId"=b."eraTransactionId"
      OR EXISTS (SELECT 1 FROM "NationalAppealSupplement" s JOIN "NationalClaimAppeal" a ON a."requestId"=s."requestId"
        WHERE s."eraId"=i."eraId" AND a."claimId"=c.id))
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

CREATE OR REPLACE FUNCTION guard_bank_statement_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Imported bank statement lines cannot be deleted' USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'UNMATCHED' THEN
            RAISE EXCEPTION 'Bank statement line must be imported as UNMATCHED' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD.status='MATCHED' AND NEW.status='UNMATCHED' AND OLD."matchedOperatorNoteId" IS NOT NULL
      AND (to_jsonb(OLD)-ARRAY['status','matchedOperatorNoteId','matchedById','matchedAt','matchRequestKey'])
          =(to_jsonb(NEW)-ARRAY['status','matchedOperatorNoteId','matchedById','matchedAt','matchRequestKey'])
      AND EXISTS (
        SELECT 1 FROM "OperatorFeeOperation" o JOIN "OperatorFeeNote" n ON n."resolutionId"=o.id AND n.resolution='REVERSE'
        WHERE o.kind='REVERSE' AND o."approvedAt" IS NOT NULL AND o."bankLineId"=OLD.id AND n.id=OLD."matchedOperatorNoteId"
          AND o."originalMatchKey"=OLD."matchRequestKey" AND o."originalMatchedById"=OLD."matchedById"
          AND o."originalMatchedAt"=OLD."matchedAt"
      ) THEN RETURN NEW;
    END IF;
    IF OLD.status='MATCHED' AND NEW.status='UNMATCHED'
      AND (to_jsonb(OLD)-ARRAY['status','matchedEraId','matchedById','matchedAt','matchRequestKey'])
        =(to_jsonb(NEW)-ARRAY['status','matchedEraId','matchedById','matchedAt','matchRequestKey'])
      AND EXISTS (
        SELECT 1 FROM "SupplementReversal" v JOIN "ClaimReceiptRefund" f ON f.id=v."refundId"
        JOIN "NationalAppealSupplement" s ON s."requestId"=v."supplementId"
        JOIN "ERATransaction" e ON e.id=s."eraId" AND e."postingRequestKey"=v."postingKey"
        WHERE s."eraId"=OLD."matchedEraId" AND f.status='POSTED' AND f."reviewedById"<>OLD."matchedById"
          AND v.matches @> jsonb_build_array(jsonb_build_object('id',OLD.id,'key',OLD."matchRequestKey"))
      ) THEN RETURN NEW;
    END IF;
    IF OLD.status = 'MATCHED' THEN
        RAISE EXCEPTION 'Matched bank statement line is immutable' USING ERRCODE = '23514';
    END IF;

    IF NEW.status <> 'MATCHED' OR ROW(
        NEW.id, NEW."hospitalId", NEW."importRequestKey", NEW."bankName",
        NEW."accountNumber", NEW."bankReference", NEW."transactionDate",
        NEW.direction, NEW.amount, NEW.description, NEW."importedById", NEW."importedAt"
    ) IS DISTINCT FROM ROW(
        OLD.id, OLD."hospitalId", OLD."importRequestKey", OLD."bankName",
        OLD."accountNumber", OLD."bankReference", OLD."transactionDate",
        OLD.direction, OLD.amount, OLD.description, OLD."importedById", OLD."importedAt"
    ) THEN
        RAISE EXCEPTION 'Bank statement line attributes are immutable' USING ERRCODE = '23514';
    END IF;

    IF NEW."matchedEraId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ERATransaction" e
        WHERE e.id = NEW."matchedEraId" AND e."hospitalId" = NEW."hospitalId" AND e.status = 'RECONCILED'
    ) THEN
        RAISE EXCEPTION 'Matched ERA must be reconciled in the same hospital' USING ERRCODE = '23514';
    END IF;

    IF NEW."matchedFeeEntryId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "GatewayClearingFeeEntry" g
        WHERE g.id = NEW."matchedFeeEntryId" AND g."hospitalId" = NEW."hospitalId" AND g.status = 'SETTLED'
    ) THEN
        RAISE EXCEPTION 'Matched gateway fee entry must be settled in the same hospital' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_era_transaction_reconciled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'RECONCILED' THEN
      RAISE EXCEPTION 'Reconciled ERA transaction is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status='PROCESSING' AND OLD.status='RECONCILED'
    AND num_nonnulls(NEW."postingRequestKey",NEW."reconciledAt",NEW."reconciledById")=0
    AND (to_jsonb(OLD)-ARRAY['status','postingRequestKey','reconciledAt','reconciledById','updatedAt'])
      =(to_jsonb(NEW)-ARRAY['status','postingRequestKey','reconciledAt','reconciledById','updatedAt'])
    AND NOT EXISTS (SELECT 1 FROM "BankStatementLine" WHERE "matchedEraId"=OLD.id)
    AND EXISTS (
      SELECT 1 FROM "SupplementReversal" v JOIN "ClaimReceiptRefund" f ON f.id=v."refundId"
      JOIN "ERALineItem" i ON i."receiptId"=f."receiptId" AND i."eraId"=OLD.id
      WHERE f.status='POSTED' AND v."postingKey"=OLD."postingRequestKey"
    ) THEN RETURN NEW;
  END IF;
  IF OLD.status = 'RECONCILED' THEN
    RAISE EXCEPTION 'Reconciled ERA transaction is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'RECONCILED' AND NEW."totalPaid" > 0 AND (
    NEW."postingRequestKey" IS NULL
    OR NEW."bankReference" IS NULL
    OR LENGTH(TRIM(NEW."bankReference")) < 5
    OR NEW."reconciledById" IS NULL
  ) THEN
    RAISE EXCEPTION 'Paid ERA reconciliation requires verified bank reference, request key and actor' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE "ClaimReceiptRefund" DROP CONSTRAINT "ClaimReceiptRefund_evidence_check", ADD CONSTRAINT "ClaimReceiptRefund_evidence_check" CHECK (
    (status = 'PENDING' AND "reviewedById" IS NULL AND "reviewedAt" IS NULL AND "reviewNote" IS NULL AND "postingEntryId" IS NULL AND "bankReference" IS NULL)
    OR (
      status IN ('POSTED', 'REJECTED') AND "reviewedById" IS NOT NULL AND "reviewedById" <> "requestedById"
      AND "reviewedAt" IS NOT NULL AND "reviewNote" IS NOT NULL AND length(btrim("reviewNote")) BETWEEN 5 AND 1000
      AND ((status = 'POSTED' AND "postingEntryId" IS NOT NULL AND ("bankReference" IS NULL OR length(btrim("bankReference")) BETWEEN 5 AND 200))
        OR (status = 'REJECTED' AND "postingEntryId" IS NULL AND "bankReference" IS NULL))
    )
  );
CREATE OR REPLACE FUNCTION require_batch_refund_debit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "SupplementReversal" WHERE "refundId"=NEW.id) THEN
    IF NEW."bankReference" IS NOT NULL OR NEW."bankLineId" IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM "SupplementReversal" v JOIN "NationalAppealSupplement" s ON s."requestId"=v."supplementId"
      JOIN "ERATransaction" e ON e.id=s."eraId" AND e.status='PROCESSING'
      JOIN "AccountingEntry" p ON p."postingKey"=concat('claim-receipt:',NEW."hospitalId",':',NEW."receiptId")
      JOIN "AccountingEntry" r ON r.id=NEW."postingEntryId" AND r."hospitalId"=NEW."hospitalId"
      WHERE v."refundId"=NEW.id AND v."matchedById"<>NEW."reviewedById" AND r."createdById"=NEW."reviewedById"
        AND r."postingKey"=concat('claim-refund:',NEW."hospitalId",':',NEW.id)
        AND NOT EXISTS (SELECT 1 FROM "ERALineItem" WHERE "eraId"=e.id AND "receiptId" IS NOT NULL)
        AND (SELECT count(*)=2 AND sum(debit)=NEW.amount AND sum(credit)=NEW.amount FROM "AccountingEntryLine" WHERE "entryId"=r.id)
        AND NOT EXISTS (SELECT "accountId",debit,credit FROM "AccountingEntryLine" WHERE "entryId"=p.id
          EXCEPT ALL SELECT "accountId",credit,debit FROM "AccountingEntryLine" WHERE "entryId"=r.id)
    ) THEN RAISE EXCEPTION 'Incomplete reversal evidence' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."bankReference" IS NULL THEN RAISE EXCEPTION 'Missing refund reference' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM "ClaimReceipt" r JOIN "Claim" c ON c.id=r."claimId"
      WHERE r.id=NEW."receiptId" AND c."batchId" IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM "BankStatementLine" WHERE id=NEW."bankLineId" AND status='MATCHED'
      AND direction='DEBIT' AND "matchedFeeEntryId" IS NULL) THEN
    RAISE EXCEPTION 'Batch refund requires a matching debit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
