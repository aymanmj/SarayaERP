BEGIN;

CREATE OR REPLACE FUNCTION guard_claim_batch_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status IN ('SUBMITTED', 'CLOSED') THEN
            RAISE EXCEPTION 'Submitted or closed claim batch cannot be deleted' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.status = 'CLOSED' THEN
        RAISE EXCEPTION 'Closed claim batch is immutable' USING ERRCODE = '23514';
    END IF;

    IF NEW.status = 'CLOSED' AND (
        NEW."adjudicationRequestKey" IS NULL
        OR (
            NEW."adjudicatedById" IS NULL
            AND NEW."clearingChannel" <> 'LOCAL_CLEARINGHOUSE'
        )
        OR NEW."adjudicatedAt" IS NULL
        OR NEW."eraTransactionId" IS NULL
    ) THEN
        RAISE EXCEPTION 'Closing claim batch requires adjudicator, timestamp, request key and generated ERA' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END $$;

COMMIT;
