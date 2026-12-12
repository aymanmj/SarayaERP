ALTER TABLE "NationalClaimAppeal" ADD COLUMN "originalDisbursementNumber" TEXT REFERENCES "NationalSettlementReceipt"("disbursementNumber") ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE TABLE "NationalAppealSupplement" (
  "requestId" TEXT PRIMARY KEY REFERENCES "NationalClaimAppeal"("requestId") ON UPDATE CASCADE ON DELETE RESTRICT,
  "deliveryId" TEXT NOT NULL UNIQUE,
  "disbursementNumber" TEXT NOT NULL UNIQUE,
  "eraId" INTEGER NOT NULL UNIQUE REFERENCES "ERATransaction"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "bankReference" TEXT NOT NULL,
  "amount" DECIMAL(18,3) NOT NULL CHECK ("amount" > 0),
  "valueDate" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION guard_national_appeal_supplement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' OR NOT EXISTS (
    SELECT 1 FROM "NationalClaimAppeal" a JOIN "Claim" c ON c.id=a."claimId"
    JOIN "NationalSettlementReceipt" s ON s."disbursementNumber"=a."originalDisbursementNumber" AND s."batchId"=c."batchId"
    JOIN "ERATransaction" e ON e.id=NEW."eraId" AND e."hospitalId"=c."hospitalId"
    WHERE a."requestId"=NEW."requestId" AND a."approvedDelta"=NEW.amount AND e."totalPaid"=NEW.amount
      AND e."bankReference"=NEW."bankReference" AND s."bankReference"<>NEW."bankReference"
      AND s."valueDate"<=NEW."valueDate" AND e."rawPayload"->>'source'='NCHIC_SUPPLEMENT'
  ) THEN RAISE EXCEPTION 'Invalid supplemental receipt' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER national_appeal_supplement_guard BEFORE INSERT OR UPDATE OR DELETE ON "NationalAppealSupplement"
FOR EACH ROW EXECUTE FUNCTION guard_national_appeal_supplement();
