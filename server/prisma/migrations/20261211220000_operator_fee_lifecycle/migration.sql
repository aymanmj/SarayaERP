BEGIN;
CREATE TABLE "OperatorFeeOperation" (
  id SERIAL PRIMARY KEY,
  "noteId" INTEGER NOT NULL REFERENCES "OperatorFeeNote"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "counterpartId" INTEGER REFERENCES "OperatorFeeNote"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('OFFSET','VOID','REVERSE')),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 500),
  "evidenceRef" TEXT NOT NULL CHECK (length(btrim("evidenceRef")) BETWEEN 3 AND 120),
  "requestId" TEXT NOT NULL,
  "requestedById" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedById" INTEGER,
  "approvedAt" TIMESTAMP(3),
  "approvalRequestId" TEXT,
  "postingEntryId" INTEGER UNIQUE REFERENCES "AccountingEntry"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "bankLineId" INTEGER REFERENCES "BankStatementLine"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "originalMatchedById" INTEGER,
  "originalMatchedAt" TIMESTAMP(3),
  "originalMatchKey" TEXT,
  UNIQUE ("noteId","requestId"),
  CHECK ((kind='OFFSET')=("counterpartId" IS NOT NULL) AND "counterpartId" IS DISTINCT FROM "noteId"),
  CHECK (num_nonnulls("approvedById","approvedAt","approvalRequestId") IN (0,3)),
  CHECK ("approvedById" IS NULL OR "approvedById"<>"requestedById"),
  CHECK (("approvedAt" IS NOT NULL AND kind<>'VOID')=("postingEntryId" IS NOT NULL)),
  CHECK (num_nonnulls("bankLineId","originalMatchedById","originalMatchedAt","originalMatchKey")
    = CASE WHEN kind='REVERSE' AND "approvedAt" IS NOT NULL THEN 4 ELSE 0 END)
);
CREATE INDEX "OperatorFeeOperation_counterpartId_idx" ON "OperatorFeeOperation" ("counterpartId");
ALTER TABLE "OperatorFeeNote" DROP CONSTRAINT "OperatorFeeNote_hospitalId_kind_reference_key",
  ALTER COLUMN "bankReference" DROP NOT NULL,
  ADD COLUMN resolution TEXT CHECK (resolution IN ('OFFSET','VOID','REVERSE')),
  ADD COLUMN "resolutionId" INTEGER REFERENCES "OperatorFeeOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CHECK ((resolution IS NULL)=("resolutionId" IS NULL));
CREATE UNIQUE INDEX operator_fee_note_live_reference ON "OperatorFeeNote" ("hospitalId",kind,reference)
 WHERE resolution IS DISTINCT FROM 'VOID' AND resolution IS DISTINCT FROM 'REVERSE';

CREATE OR REPLACE FUNCTION check_operator_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance NUMERIC; operation "OperatorFeeOperation"%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.resolution IS NULL AND NEW.resolution IS NOT NULL
    AND (to_jsonb(OLD)-ARRAY['resolution','resolutionId'])=(to_jsonb(NEW)-ARRAY['resolution','resolutionId']) THEN
    SELECT * INTO operation FROM "OperatorFeeOperation" WHERE id=NEW."resolutionId" AND "approvedAt" IS NOT NULL
      AND (NEW.id="noteId" OR NEW.id="counterpartId") AND kind=NEW.resolution;
    IF NOT FOUND OR (NEW.resolution='REVERSE')<>(NEW."postingEntryId" IS NOT NULL) OR
      (NEW.resolution='OFFSET' AND NEW."bankReference" IS NOT NULL) THEN
      RAISE EXCEPTION 'Invalid note resolution' USING ERRCODE='23514';
    END IF;
    IF NEW.resolution IN ('VOID','REVERSE') THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND (OLD.resolution IS NOT NULL OR NEW.resolution IS NOT NULL OR OLD."postingEntryId" IS NOT NULL OR NEW."postingEntryId" IS NULL
    OR (to_jsonb(OLD)-'postingEntryId') IS DISTINCT FROM (to_jsonb(NEW)-'postingEntryId')) THEN
    RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514';
  ELSIF TG_OP='INSERT' AND (NEW."postingEntryId" IS NOT NULL OR NEW.resolution IS NOT NULL) THEN
    RAISE EXCEPTION 'Operator note requires a separate match' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "ClaimBatch" WHERE id=NEW."batchId" AND "hospitalId"=NEW."hospitalId" FOR UPDATE;
  SELECT c."feeAmount"-r."feeAmount"-COALESCE((
    SELECT sum(CASE WHEN n.kind='DEBIT_NOTE' THEN n.amount ELSE -n.amount END)
      FROM "OperatorFeeNote" n WHERE n."batchId"=b.id AND ((n."postingEntryId" IS NOT NULL AND n.resolution IS NULL) OR n.resolution='OFFSET')
  ),0) INTO balance
    FROM "ClaimBatch" b JOIN "NationalSettlementReceipt" r ON r."batchId"=b.id AND r.status='LINKED'
    JOIN "ERATransaction" e ON e.id=b."eraTransactionId" AND e.status='RECONCILED'
    JOIN "NationalSettlementReview" v ON v.id=NEW."reviewId" AND v."batchId"=b.id AND v.action='POST_CLOSING'
    JOIN "NationalSettlementCorrection" c ON c.id=v."correctionId"
    JOIN "User" u ON u.id=NEW."recordedById" AND u."hospitalId"=b."hospitalId"
    WHERE b.id=NEW."batchId" AND b."hospitalId"=NEW."hospitalId" AND b.status='CLOSED'
      AND NEW."bankReference" IS DISTINCT FROM r."bankReference"
      AND v.id=(SELECT max(id) FROM "NationalSettlementReview" WHERE "batchId"=b.id AND action='POST_CLOSING');
  IF balance IS NULL OR abs(balance)<NEW.amount OR (balance>0)<>(NEW.kind='DEBIT_NOTE') THEN
    RAISE EXCEPTION 'Operator note differs from the outstanding balance' USING ERRCODE='23514';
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


CREATE OR REPLACE FUNCTION check_operator_note_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.resolution IS NULL AND NEW."postingEntryId" IS NOT NULL AND NOT EXISTS (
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


CREATE FUNCTION guard_operator_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator operation is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW."approvedAt" IS NULL THEN
    PERFORM 1 FROM "OperatorFeeNote" n JOIN "User" u ON u.id=NEW."requestedById" AND u."hospitalId"=n."hospitalId"
      WHERE n.id=NEW."noteId" AND n.resolution IS NULL;
    IF FOUND THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND OLD."approvedAt" IS NULL AND NEW."approvedAt" IS NOT NULL AND
    (to_jsonb(OLD)-ARRAY['approvedById','approvedAt','approvalRequestId','postingEntryId','bankLineId',
      'originalMatchedById','originalMatchedAt','originalMatchKey']) =
    (to_jsonb(NEW)-ARRAY['approvedById','approvedAt','approvalRequestId','postingEntryId','bankLineId',
      'originalMatchedById','originalMatchedAt','originalMatchKey']) THEN
    PERFORM 1 FROM "OperatorFeeNote" n JOIN "User" u ON u.id=NEW."approvedById" AND u."hospitalId"=n."hospitalId"
      WHERE n.id=NEW."noteId" AND n.resolution IS NULL AND u."isActive" AND NOT u."isDeleted"
        AND (NEW.kind='VOID' OR u.id<>n."recordedById")
        AND u.id IS DISTINCT FROM NEW."originalMatchedById";
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Invalid operator operation approval' USING ERRCODE='23514';
END $$;
CREATE TRIGGER operator_operation_guard BEFORE INSERT OR UPDATE OR DELETE ON "OperatorFeeOperation"
  FOR EACH ROW EXECUTE FUNCTION guard_operator_operation();

CREATE FUNCTION verify_operator_operation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject "OperatorFeeNote"%ROWTYPE; other "OperatorFeeNote"%ROWTYPE; account_id INTEGER;
BEGIN
  SELECT * INTO subject FROM "OperatorFeeNote" WHERE id=NEW."noteId" AND "resolutionId"=NEW.id AND resolution=NEW.kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing operator note resolution' USING ERRCODE='23514'; END IF;
  IF NEW.kind='VOID' THEN RETURN NEW; END IF;
  PERFORM 1 FROM "AccountingEntry" WHERE id=NEW."postingEntryId" AND "hospitalId"=subject."hospitalId"
    AND "createdById"=NEW."approvedById" AND "postingKey"=concat('gateway-clearing-fee:operator-operation:',NEW.id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing operator journal' USING ERRCODE='23514'; END IF;
  IF NEW.kind='OFFSET' THEN
    SELECT * INTO other FROM "OperatorFeeNote" WHERE id=NEW."counterpartId" AND "resolutionId"=NEW.id AND resolution='OFFSET'
      AND "hospitalId"=subject."hospitalId" AND "batchId"<>subject."batchId" AND kind<>subject.kind
      AND "recordedById"<>NEW."approvedById" AND amount=subject.amount;
    IF FOUND THEN
      SELECT a."payableAccountId" INTO account_id FROM "GatewayClearingFeeEntry" a
        JOIN "GatewayClearingFeeEntry" b ON b."claimBatchId"=other."batchId" AND b."hospitalId"=a."hospitalId"
        AND b."payableAccountId"=a."payableAccountId" AND b.status='SETTLED'
        WHERE a."claimBatchId"=subject."batchId" AND a."hospitalId"=subject."hospitalId" AND a.status='SETTLED';
      IF account_id IS NOT NULL AND
        (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")=2 AND
        EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId" AND "accountId"=account_id AND debit=subject.amount AND credit=0) AND
        EXISTS (SELECT 1 FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId" AND "accountId"=account_id AND credit=subject.amount AND debit=0)
      THEN RETURN NEW; END IF;
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "BankStatementLine" WHERE id=NEW."bankLineId" AND status='UNMATCHED'
    AND "hospitalId"=subject."hospitalId" AND "bankReference"=subject."bankReference" AND amount=subject.amount)
    AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")=2
    AND (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=subject."postingEntryId")=2
    AND NOT EXISTS (
      (SELECT "accountId", debit, credit FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")
      EXCEPT ALL
      (SELECT "accountId", credit, debit FROM "AccountingEntryLine" WHERE "entryId"=subject."postingEntryId")
    ) THEN RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invalid operator offset or reversal' USING ERRCODE='23514';
END $$;
CREATE CONSTRAINT TRIGGER operator_operation_posted AFTER UPDATE ON "OperatorFeeOperation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."approvedAt" IS NOT NULL)
  EXECUTE FUNCTION verify_operator_operation();
COMMIT;
