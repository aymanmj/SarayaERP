BEGIN;
CREATE TABLE "NationalSettlementCorrection" (
  id SERIAL PRIMARY KEY,
  "batchId" INTEGER NOT NULL UNIQUE REFERENCES "NationalSettlementReceipt"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "deliveryId" TEXT NOT NULL UNIQUE,
  "correctionNumber" TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 200),
  "evidenceRef" TEXT NOT NULL CHECK (length(trim("evidenceRef")) BETWEEN 1 AND 200),
  "originalGross" DECIMAL(18,3) NOT NULL,
  "originalFee" DECIMAL(18,3) NOT NULL,
  "originalNet" DECIMAL(18,3) NOT NULL,
  "grossAmount" DECIMAL(18,3) NOT NULL,
  "feeAmount" DECIMAL(18,3) NOT NULL CHECK ("feeAmount" >= 0),
  "netAmount" DECIMAL(18,3) NOT NULL CHECK ("netAmount" > 0 AND "netAmount" = "grossAmount" - "feeAmount"),
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (("grossAmount","feeAmount","netAmount") <> ("originalGross","originalFee","originalNet"))
);
ALTER TABLE "NationalSettlementReview"
  ADD COLUMN "correctionId" INTEGER REFERENCES "NationalSettlementCorrection"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "NationalSettlementReview_action_check",
  DROP CONSTRAINT "NationalSettlementReview_check",
  ADD CHECK (action IN ('ESCALATE','RETURN','LINK_REFERENCE','APPLY_CORRECTION')),
  ADD CHECK ((action IN ('LINK_REFERENCE','APPLY_CORRECTION')) = ("bankLineId" IS NOT NULL));

CREATE FUNCTION guard_national_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM 1 FROM "NationalSettlementReceipt"
      WHERE "batchId"=NEW."batchId" AND "deliveryId" <> NEW."deliveryId"
        AND ("grossAmount","feeAmount","netAmount")=(NEW."originalGross",NEW."originalFee",NEW."originalNet")
      FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Invalid or immutable correction' USING ERRCODE='23514';
END $$;
CREATE TRIGGER national_correction_guard BEFORE INSERT OR UPDATE OR DELETE ON "NationalSettlementCorrection"
FOR EACH ROW EXECUTE FUNCTION guard_national_correction();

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
  IF NEW."correctionId" IS DISTINCT FROM (SELECT id FROM "NationalSettlementCorrection" WHERE "batchId"=NEW."batchId")
    OR (NEW.action='LINK_REFERENCE' AND NEW."correctionId" IS NOT NULL)
    OR (NEW.action='APPLY_CORRECTION' AND NEW."correctionId" IS NULL)
    OR NEW."previousId" <> COALESCE(prior.id,0)
    OR (NEW.action = 'ESCALATE' AND prior."correctionId" IS NOT DISTINCT FROM NEW."correctionId" AND COALESCE(prior.action,'RETURN') <> 'RETURN')
    OR (NEW.action <> 'ESCALATE' AND (prior."correctionId" IS DISTINCT FROM NEW."correctionId" OR prior.action IS DISTINCT FROM 'ESCALATE' OR prior."actorId" = NEW."actorId")) THEN
    RAISE EXCEPTION 'Invalid national review transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION guard_national_amounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."grossAmount",OLD."feeAmount",OLD."netAmount") IS DISTINCT FROM (NEW."grossAmount",NEW."feeAmount",NEW."netAmount")
     OR (NEW.status='LINKED' AND EXISTS (SELECT 1 FROM "NationalSettlementCorrection" WHERE "batchId"=OLD."batchId")) THEN
    PERFORM 1 FROM "NationalSettlementCorrection" c
      JOIN "NationalSettlementReview" v ON v."correctionId"=c.id AND v.action='APPLY_CORRECTION'
      JOIN "ClaimBatch" b ON b.id=c."batchId"
      JOIN "ERATransaction" e ON e.id=b."eraTransactionId" AND e.status='PROCESSING' AND e."totalPaid"=c."grossAmount"
      JOIN "BankStatementLine" l ON l.id=v."bankLineId" AND l."hospitalId"=b."hospitalId"
        AND l.direction='CREDIT' AND l.status='UNMATCHED' AND l.amount=c."netAmount" AND l."bankReference"=OLD."bankReference"
      WHERE c."batchId"=OLD."batchId" AND OLD.status='DISCREPANCY' AND NEW.status='LINKED'
        AND (c."grossAmount",c."feeAmount",c."netAmount")=(NEW."grossAmount",NEW."feeAmount",NEW."netAmount");
    IF NOT FOUND THEN RAISE EXCEPTION 'Unapproved settlement correction' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER national_amount_guard BEFORE UPDATE ON "NationalSettlementReceipt"
FOR EACH ROW EXECUTE FUNCTION guard_national_amounts();
COMMIT;
