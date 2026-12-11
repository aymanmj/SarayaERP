BEGIN;
ALTER TABLE "OperatorFeeOperation" DROP CONSTRAINT "OperatorFeeOperation_kind_check",
  ADD CHECK (kind IN ('OFFSET','VOID','REVERSE','REVERSE_OFFSET')),
  ADD COLUMN "sourceOperationId" INTEGER REFERENCES "OperatorFeeOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CHECK ((kind='REVERSE_OFFSET')=("sourceOperationId" IS NOT NULL) AND "sourceOperationId" IS DISTINCT FROM id);
CREATE UNIQUE INDEX operator_offset_reversal_once ON "OperatorFeeOperation" ("sourceOperationId") WHERE kind='REVERSE_OFFSET' AND "approvedAt" IS NOT NULL;
ALTER TABLE "OperatorFeeNote" ADD COLUMN "offsetReversalId" INTEGER REFERENCES "OperatorFeeOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CHECK ("offsetReversalId" IS NULL OR resolution IS NOT DISTINCT FROM 'OFFSET');
DROP INDEX operator_fee_note_live_reference;
CREATE UNIQUE INDEX operator_fee_note_live_reference ON "OperatorFeeNote" ("hospitalId",kind,reference)
 WHERE resolution IS DISTINCT FROM 'VOID' AND resolution IS DISTINCT FROM 'REVERSE' AND "offsetReversalId" IS NULL;

CREATE TABLE "OperatorFeeOffsetMember" (
  "operationId" INTEGER NOT NULL REFERENCES "OperatorFeeOperation"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "noteId" INTEGER NOT NULL REFERENCES "OperatorFeeNote"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("operationId","noteId")
);
CREATE INDEX "OperatorFeeOffsetMember_noteId_idx" ON "OperatorFeeOffsetMember" ("noteId");
INSERT INTO "OperatorFeeOffsetMember" ("operationId","noteId")
  SELECT id,"noteId" FROM "OperatorFeeOperation" WHERE kind='OFFSET'
  UNION ALL SELECT id,"counterpartId" FROM "OperatorFeeOperation" WHERE kind='OFFSET';

CREATE FUNCTION guard_operator_offset_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM "OperatorFeeOperation" o JOIN "OperatorFeeNote" a ON a.id=o."noteId"
      JOIN "OperatorFeeNote" n ON n.id=NEW."noteId" AND n."hospitalId"=a."hospitalId"
      WHERE o.id=NEW."operationId" AND o.kind='OFFSET' AND o."approvedAt" IS NULL
      FOR UPDATE OF o;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Offset membership is immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER operator_offset_member_guard BEFORE INSERT OR UPDATE OR DELETE ON "OperatorFeeOffsetMember"
  FOR EACH ROW EXECUTE FUNCTION guard_operator_offset_member();

CREATE OR REPLACE FUNCTION check_operator_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance NUMERIC; operation "OperatorFeeOperation"%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.resolution='OFFSET' AND OLD."offsetReversalId" IS NULL AND NEW."offsetReversalId" IS NOT NULL
    AND (to_jsonb(OLD)-'offsetReversalId')=(to_jsonb(NEW)-'offsetReversalId') THEN
    PERFORM 1 FROM "OperatorFeeOperation" o
      JOIN "OperatorFeeOffsetMember" m ON m."operationId"=o."sourceOperationId" AND m."noteId"=NEW.id
      WHERE o.id=NEW."offsetReversalId" AND o.kind='REVERSE_OFFSET'
        AND o."approvedAt" IS NOT NULL AND o."sourceOperationId"=OLD."resolutionId";
    IF FOUND THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Unapproved offset reversal' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND OLD.resolution IS NULL AND NEW.resolution IS NOT NULL
    AND (to_jsonb(OLD)-ARRAY['resolution','resolutionId'])=(to_jsonb(NEW)-ARRAY['resolution','resolutionId']) THEN
    SELECT * INTO operation FROM "OperatorFeeOperation" WHERE id=NEW."resolutionId" AND "approvedAt" IS NOT NULL
      AND kind=NEW.resolution
      AND ((kind<>'OFFSET' AND NEW.id="noteId") OR EXISTS (
        SELECT 1 FROM "OperatorFeeOffsetMember" m WHERE m."operationId"=NEW."resolutionId" AND m."noteId"=NEW.id
      ));
    IF NOT FOUND OR (NEW.resolution='REVERSE')<>(NEW."postingEntryId" IS NOT NULL) OR
      (NEW.resolution='OFFSET' AND NEW."bankReference" IS NOT NULL) THEN
      RAISE EXCEPTION 'Invalid note resolution' USING ERRCODE='23514';
    END IF;
    IF NEW.resolution IN ('VOID','REVERSE') THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND (OLD.resolution IS NOT NULL OR NEW.resolution IS NOT NULL OR OLD."postingEntryId" IS NOT NULL OR NEW."postingEntryId" IS NULL
    OR (to_jsonb(OLD)-'postingEntryId') IS DISTINCT FROM (to_jsonb(NEW)-'postingEntryId')) THEN
    RAISE EXCEPTION 'Operator note is immutable' USING ERRCODE='23514';
  ELSIF TG_OP='INSERT' AND (NEW."postingEntryId" IS NOT NULL OR NEW.resolution IS NOT NULL OR NEW."offsetReversalId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Operator note requires a separate match' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM "ClaimBatch" WHERE id=NEW."batchId" AND "hospitalId"=NEW."hospitalId" FOR UPDATE;
  SELECT c."feeAmount"-r."feeAmount"-COALESCE((
    SELECT sum(CASE WHEN n.kind='DEBIT_NOTE' THEN n.amount ELSE -n.amount END)
      FROM "OperatorFeeNote" n WHERE n."batchId"=b.id AND ((n."postingEntryId" IS NOT NULL AND n.resolution IS NULL) OR (n.resolution='OFFSET' AND n."offsetReversalId" IS NULL))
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


CREATE OR REPLACE FUNCTION guard_operator_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator operation is immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' AND NEW."approvedAt" IS NULL THEN
    PERFORM 1 FROM "OperatorFeeNote" n JOIN "User" u ON u.id=NEW."requestedById" AND u."hospitalId"=n."hospitalId"
      WHERE n.id=NEW."noteId" AND (n.resolution IS NULL OR (NEW.kind='REVERSE_OFFSET' AND n.resolution='OFFSET'
        AND n."resolutionId"=NEW."sourceOperationId" AND n."offsetReversalId" IS NULL));
    IF FOUND THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE' AND OLD."approvedAt" IS NULL AND NEW."approvedAt" IS NOT NULL AND
    (to_jsonb(OLD)-ARRAY['approvedById','approvedAt','approvalRequestId','postingEntryId','bankLineId',
      'originalMatchedById','originalMatchedAt','originalMatchKey']) =
    (to_jsonb(NEW)-ARRAY['approvedById','approvedAt','approvalRequestId','postingEntryId','bankLineId',
      'originalMatchedById','originalMatchedAt','originalMatchKey']) THEN
    PERFORM 1 FROM "OperatorFeeNote" n JOIN "User" u ON u.id=NEW."approvedById" AND u."hospitalId"=n."hospitalId"
      WHERE n.id=NEW."noteId" AND (n.resolution IS NULL OR (NEW.kind='REVERSE_OFFSET' AND n.resolution='OFFSET'
          AND n."resolutionId"=NEW."sourceOperationId" AND n."offsetReversalId" IS NULL)) AND u."isActive" AND NOT u."isDeleted"
        AND (NEW.kind='VOID' OR u.id<>n."recordedById")
        AND u.id IS DISTINCT FROM NEW."originalMatchedById";
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Invalid operator operation approval' USING ERRCODE='23514';
END $$;

CREATE OR REPLACE FUNCTION verify_operator_operation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE subject "OperatorFeeNote"%ROWTYPE; source "OperatorFeeOperation"%ROWTYPE; member_count INT;
BEGIN
  SELECT * INTO subject FROM "OperatorFeeNote" WHERE id=NEW."noteId" AND ((NEW.kind='REVERSE_OFFSET' AND "offsetReversalId"=NEW.id) OR ("resolutionId"=NEW.id AND resolution=NEW.kind));
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing operator note resolution' USING ERRCODE='23514'; END IF;
  IF NEW.kind='VOID' THEN RETURN NEW; END IF;
  PERFORM 1 FROM "AccountingEntry" WHERE id=NEW."postingEntryId" AND "hospitalId"=subject."hospitalId"
    AND "createdById"=NEW."approvedById" AND "postingKey"=concat('gateway-clearing-fee:operator-operation:',NEW.id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing operator journal' USING ERRCODE='23514'; END IF;
  IF NEW.kind='OFFSET' THEN
    SELECT count(*) INTO member_count FROM "OperatorFeeOffsetMember" WHERE "operationId"=NEW.id;
    IF member_count BETWEEN 2 AND 50
      AND EXISTS (SELECT 1 FROM "OperatorFeeOffsetMember" WHERE "operationId"=NEW.id AND "noteId"=NEW."noteId")
      AND EXISTS (SELECT 1 FROM "OperatorFeeOffsetMember" WHERE "operationId"=NEW.id AND "noteId"=NEW."counterpartId")
      AND NOT EXISTS (
        SELECT 1 FROM "OperatorFeeOffsetMember" m JOIN "OperatorFeeNote" n ON n.id=m."noteId"
        LEFT JOIN "GatewayClearingFeeEntry" f ON f."claimBatchId"=n."batchId" AND f."hospitalId"=subject."hospitalId" AND f.status='SETTLED'
        WHERE m."operationId"=NEW.id AND (
          n."hospitalId"<>subject."hospitalId" OR n."recordedById"=NEW."approvedById"
          OR n.resolution IS DISTINCT FROM 'OFFSET' OR n."resolutionId" IS DISTINCT FROM NEW.id OR f.id IS NULL
        )
      )
      AND (SELECT count(DISTINCT n."batchId") FROM "OperatorFeeOffsetMember" m JOIN "OperatorFeeNote" n ON n.id=m."noteId"
        WHERE m."operationId"=NEW.id)>1
      AND (SELECT count(DISTINCT "accountId")=1 AND count(*)=member_count AND sum(debit)=sum(credit) AND sum(debit)>0
        FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")
      AND NOT EXISTS (
        (SELECT f."payableAccountId", CASE WHEN n.kind='DEBIT_NOTE' THEN n.amount ELSE 0 END,
          CASE WHEN n.kind='CREDIT_NOTE' THEN n.amount ELSE 0 END
          FROM "OperatorFeeOffsetMember" m JOIN "OperatorFeeNote" n ON n.id=m."noteId"
          JOIN "GatewayClearingFeeEntry" f ON f."claimBatchId"=n."batchId" WHERE m."operationId"=NEW.id)
        EXCEPT ALL
        (SELECT "accountId",debit,credit FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")
      ) THEN RETURN NEW; END IF;
  ELSIF NEW.kind='REVERSE_OFFSET' THEN
    SELECT * INTO source FROM "OperatorFeeOperation" WHERE id=NEW."sourceOperationId" AND kind='OFFSET' AND "approvedAt" IS NOT NULL;
    IF FOUND AND source."approvedById"<>NEW."approvedById" AND NOT EXISTS (
      SELECT 1 FROM "OperatorFeeOffsetMember" m JOIN "OperatorFeeNote" n ON n.id=m."noteId"
      WHERE m."operationId"=source.id AND (n."hospitalId"<>subject."hospitalId" OR n."offsetReversalId" IS DISTINCT FROM NEW.id
        OR n."recordedById"=NEW."approvedById" OR n."resolutionId" IS DISTINCT FROM source.id)
    ) AND
      (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=source."postingEntryId") =
      (SELECT count(*) FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")
      AND NOT EXISTS (
        (SELECT "accountId", debit, credit FROM "AccountingEntryLine" WHERE "entryId"=NEW."postingEntryId")
        EXCEPT ALL
        (SELECT "accountId", credit, debit FROM "AccountingEntryLine" WHERE "entryId"=source."postingEntryId")
      ) THEN RETURN NEW; END IF;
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

COMMIT;
