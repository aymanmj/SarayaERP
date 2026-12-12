CREATE TABLE "AppealReconciliationResult" (
  id TEXT PRIMARY KEY,
  "appealId" INTEGER NOT NULL REFERENCES "AppealDisbursement"("appealId") ON DELETE RESTRICT ON UPDATE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence>0),
  action TEXT NOT NULL CHECK (action IN ('MATCHED','REFUNDED','REVERSED')),
  amount DECIMAL(19,3) NOT NULL CHECK(amount>0),
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("appealId",sequence)
);
CREATE FUNCTION guard_appeal_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total NUMERIC; refunded NUMERIC; last_event TEXT; last_seq INTEGER;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable supplemental result' USING ERRCODE='23514'; END IF;
  SELECT amount INTO total FROM "AppealDisbursement" WHERE "appealId"=NEW."appealId" FOR UPDATE;
  SELECT sequence,action INTO last_seq,last_event FROM "AppealReconciliationResult"
    WHERE "appealId"=NEW."appealId" ORDER BY sequence DESC LIMIT 1;
  SELECT coalesce(sum(amount),0) INTO refunded FROM "AppealReconciliationResult"
    WHERE "appealId"=NEW."appealId" AND action='REFUNDED';
  IF NEW.sequence<>coalesce(last_seq,0)+1 OR
    (NEW.action='MATCHED') IS DISTINCT FROM (last_event IS NULL OR last_event='REVERSED') OR
    (NEW.action='REVERSED' AND last_event IS DISTINCT FROM 'MATCHED') OR
    (NEW.action='REFUNDED' AND refunded+NEW.amount>total) OR
    (NEW.action<>'REFUNDED' AND NEW.amount<>total)
  THEN RAISE EXCEPTION 'Invalid supplemental result transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_appeal_reconciliation BEFORE INSERT OR UPDATE OR DELETE ON "AppealReconciliationResult"
FOR EACH ROW EXECUTE FUNCTION guard_appeal_reconciliation();
