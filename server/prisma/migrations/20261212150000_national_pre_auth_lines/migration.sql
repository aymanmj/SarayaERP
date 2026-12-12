CREATE TABLE "NationalPreAuthLine" (
  "preAuthorizationId" INTEGER NOT NULL REFERENCES "PreAuthorization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "sequence" INTEGER NOT NULL CHECK ("sequence" > 0),
  "serviceCode" TEXT NOT NULL CHECK (length(btrim("serviceCode")) > 0),
  "requestedAmount" DECIMAL(18,3) NOT NULL CHECK ("requestedAmount" > 0),
  "approvedAmount" DECIMAL(18,3) CHECK ("approvedAmount" BETWEEN 0 AND "requestedAmount"),
  PRIMARY KEY ("preAuthorizationId","sequence")
);
CREATE UNIQUE INDEX "NationalPreAuthLine_preAuthorizationId_serviceCode_key" ON "NationalPreAuthLine"("preAuthorizationId","serviceCode");
