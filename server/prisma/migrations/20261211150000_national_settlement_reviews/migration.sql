BEGIN;
CREATE TABLE "NationalSettlementReview" (
  id SERIAL PRIMARY KEY,
  "batchId" INTEGER NOT NULL REFERENCES "NationalSettlementReceipt"("batchId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "requestId" TEXT NOT NULL,
  "previousId" INTEGER NOT NULL CHECK ("previousId" >= 0),
  "actorId" INTEGER NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('ESCALATE','RETURN','LINK_REFERENCE')),
  note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 10 AND 500),
  "eraReference" TEXT,
  "bankLineId" INTEGER REFERENCES "BankStatementLine"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((action = 'LINK_REFERENCE') = ("bankLineId" IS NOT NULL))
);
CREATE UNIQUE INDEX "NationalSettlementReview_batchId_requestId_key" ON "NationalSettlementReview" ("batchId","requestId");
CREATE UNIQUE INDEX "NationalSettlementReview_batchId_previousId_key" ON "NationalSettlementReview" ("batchId","previousId");
CREATE INDEX "NationalSettlementReview_batchId_id_idx" ON "NationalSettlementReview" ("batchId",id);
CREATE UNIQUE INDEX national_review_bank_line_once ON "NationalSettlementReview" ("bankLineId") WHERE "bankLineId" IS NOT NULL;
CREATE FUNCTION guard_national_review() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW."previousId" <> COALESCE(prior.id,0)
    OR (NEW.action = 'ESCALATE' AND COALESCE(prior.action,'RETURN') <> 'RETURN')
    OR (NEW.action <> 'ESCALATE' AND (prior.action IS DISTINCT FROM 'ESCALATE' OR prior."actorId" = NEW."actorId")) THEN
    RAISE EXCEPTION 'Invalid national review transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER national_review_guard BEFORE INSERT OR UPDATE OR DELETE ON "NationalSettlementReview"
FOR EACH ROW EXECUTE FUNCTION guard_national_review();
COMMIT;
