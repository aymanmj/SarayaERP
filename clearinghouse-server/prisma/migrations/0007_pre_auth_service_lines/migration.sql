CREATE TABLE "PreAuthServiceLine" (
  "preAuthCaseId" INTEGER NOT NULL REFERENCES "PreAuthCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "sequence" INTEGER NOT NULL CHECK ("sequence" > 0),
  "serviceCode" TEXT NOT NULL CHECK (length(btrim("serviceCode")) > 0),
  "requestedAmount" DECIMAL(19,3) NOT NULL CHECK ("requestedAmount" > 0),
  "approvedAmount" DECIMAL(19,3) CHECK ("approvedAmount" BETWEEN 0 AND "requestedAmount"),
  "allocatedAmount" DECIMAL(19,3) NOT NULL DEFAULT 0 CHECK ("allocatedAmount" BETWEEN 0 AND COALESCE("approvedAmount",0)),
  PRIMARY KEY ("preAuthCaseId","sequence")
);
CREATE UNIQUE INDEX "PreAuthServiceLine_preAuthCaseId_serviceCode_key" ON "PreAuthServiceLine"("preAuthCaseId","serviceCode");
CREATE INDEX "ClaimEnvelope_preAuthCaseId_idx" ON "ClaimEnvelope"("preAuthCaseId");
