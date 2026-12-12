ALTER TABLE "NationalClaimAppeal"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "leaseUntil" TIMESTAMP(3);

-- A pre-upgrade sender may still be waiting for an acknowledgement.
UPDATE "NationalClaimAppeal"
SET "nextAttemptAt" = CURRENT_TIMESTAMP + INTERVAL '90 seconds'
WHERE "status" = 'SENDING';

CREATE INDEX "NationalClaimAppeal_status_nextAttemptAt_idx"
  ON "NationalClaimAppeal"("status", "nextAttemptAt");
