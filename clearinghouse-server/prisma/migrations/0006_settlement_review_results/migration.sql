BEGIN;
DROP INDEX settlement_correction_once;
CREATE UNIQUE INDEX settlement_revision_predecessor ON "OutboxDelivery" ("entityId", (coalesce(payload->>'previousCorrectionNumber','')))
 WHERE "eventType"='CLAIM_BATCH_SETTLEMENT_CORRECTED';
CREATE UNIQUE INDEX settlement_result_request ON "OutboxDelivery" ("entityId",(payload->>'requestId'))
 WHERE "eventType"='SETTLEMENT_REVIEW_RESULT';
CREATE UNIQUE INDEX settlement_result_review ON "OutboxDelivery" ("entityId",(payload->>'reviewId'))
 WHERE "eventType"='SETTLEMENT_REVIEW_RESULT';
CREATE OR REPLACE FUNCTION protect_settlement_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."eventType" IN ('CLAIM_BATCH_SETTLED','CLAIM_BATCH_SETTLEMENT_CORRECTED','SETTLEMENT_REVIEW_RESULT') THEN
    IF TG_OP = 'DELETE' OR
       (OLD."eventType",OLD."entityType",OLD."entityId",OLD."targetActorType",OLD."targetOrgId",
        OLD."deliveryId",OLD.payload)
       IS DISTINCT FROM
       (NEW."eventType",NEW."entityType",NEW."entityId",NEW."targetActorType",NEW."targetOrgId",
        NEW."deliveryId",NEW.payload) THEN
      RAISE EXCEPTION 'Settlement notice is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
COMMIT;
