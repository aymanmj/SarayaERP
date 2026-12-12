ALTER TABLE "ClaimAppeal" ADD COLUMN "originalDisbursementNumber" TEXT REFERENCES "SettlementDisbursement"("disbursementNumber") ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE TABLE "AppealDisbursement" (
  "appealId" INTEGER PRIMARY KEY REFERENCES "ClaimAppeal"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "disbursementNumber" TEXT NOT NULL UNIQUE,
  "payerOrgId" INTEGER NOT NULL,
  "bankTransferRef" TEXT NOT NULL CHECK ("bankTransferRef" = upper(btrim("bankTransferRef")) AND length("bankTransferRef") >= 3),
  "amount" DECIMAL(19,3) NOT NULL CHECK ("amount" > 0),
  "valueDate" TIMESTAMP(3) NOT NULL,
  "settledByUserId" INTEGER,
  "settledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("payerOrgId","bankTransferRef")
);
CREATE FUNCTION guard_appeal_disbursement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' OR NOT EXISTS (
    SELECT 1 FROM "ClaimAppeal" a JOIN "SettlementDisbursement" d ON d."disbursementNumber"=a."originalDisbursementNumber"
    WHERE a.id=NEW."appealId" AND a."payerOrgId"=NEW."payerOrgId" AND d."payerOrgId"=a."payerOrgId"
      AND d."batchId"=a."batchId" AND d."providerOrgId"=a."providerOrgId"
      AND a.status IN ('APPROVED','PARTIALLY_APPROVED') AND a."approvedDeltaAmount"=NEW.amount
      AND d."valueDate" <= NEW."valueDate" AND upper(btrim(d."bankTransferRef")) <> NEW."bankTransferRef"
  ) THEN RAISE EXCEPTION 'Invalid supplemental payment' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appeal_disbursement_guard BEFORE INSERT OR UPDATE OR DELETE ON "AppealDisbursement"
FOR EACH ROW EXECUTE FUNCTION guard_appeal_disbursement();
