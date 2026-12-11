BEGIN;

-- One signed correction per disbursement. Transport signatures and digests refresh on delivery.
CREATE UNIQUE INDEX settlement_correction_once ON "OutboxDelivery" ("entityId")
  WHERE "eventType" = 'CLAIM_BATCH_SETTLEMENT_CORRECTED';
CREATE UNIQUE INDEX settlement_correction_number ON "OutboxDelivery" (lower(payload->>'correctionNumber'))
  WHERE "eventType" = 'CLAIM_BATCH_SETTLEMENT_CORRECTED';

CREATE FUNCTION protect_settlement_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."eventType" IN ('CLAIM_BATCH_SETTLED','CLAIM_BATCH_SETTLEMENT_CORRECTED') THEN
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
CREATE TRIGGER settlement_notice_guard BEFORE UPDATE OR DELETE ON "OutboxDelivery"
FOR EACH ROW EXECUTE FUNCTION protect_settlement_notice();
COMMIT;
