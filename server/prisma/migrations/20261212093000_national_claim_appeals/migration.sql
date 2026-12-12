CREATE TABLE "NationalClaimAppeal" (
  "requestId" TEXT PRIMARY KEY,
  "claimId" INTEGER NOT NULL REFERENCES "Claim"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "requestedById" INTEGER NOT NULL,
  "previousStatus" "ClaimStatus" NOT NULL,
  "approvedBefore" DECIMAL(18,3) NOT NULL CHECK ("approvedBefore" >= 0),
  "disputedAmount" DECIMAL(18,3) NOT NULL CHECK ("disputedAmount" > 0),
  "justification" TEXT NOT NULL,
  "supportingDocRefs" TEXT[] NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SENDING',
  "appealNumber" TEXT UNIQUE,
  "remoteId" INTEGER,
  "deliveryId" TEXT UNIQUE,
  "approvedDelta" DECIMAL(18,3),
  "decisionReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  CHECK (
    ("status" IN ('SENDING','SUBMITTED') AND "decidedAt" IS NULL AND "approvedDelta" IS NULL AND "deliveryId" IS NULL)
    OR ("decidedAt" IS NOT NULL AND "deliveryId" IS NOT NULL AND "appealNumber" IS NOT NULL
        AND "approvedDelta" IS NOT NULL AND (
          ("status" = 'REJECTED' AND "approvedDelta" = 0)
          OR ("status" = 'APPROVED' AND "approvedDelta" = "disputedAmount")
          OR ("status" = 'PARTIALLY_APPROVED' AND "approvedDelta" > 0 AND "approvedDelta" < "disputedAmount")
        ))
  )
);
CREATE INDEX "NationalClaimAppeal_claimId_status_idx" ON "NationalClaimAppeal"("claimId","status");
CREATE UNIQUE INDEX "NationalClaimAppeal_one_pending" ON "NationalClaimAppeal"("claimId")
  WHERE "decidedAt" IS NULL;
