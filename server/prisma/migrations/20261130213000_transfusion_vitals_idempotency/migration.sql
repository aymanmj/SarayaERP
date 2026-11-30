ALTER TABLE "BloodTransfusionEvent"
    ADD COLUMN "requestKey" UUID,
    ADD COLUMN "requestFingerprint" TEXT;

ALTER TABLE "BloodTransfusionEvent"
    ADD CONSTRAINT "BloodTransfusionEvent_request_identity_chk" CHECK (
        ("requestKey" IS NULL AND "requestFingerprint" IS NULL)
        OR ("requestKey" IS NOT NULL AND "requestFingerprint" IS NOT NULL
            AND "requestFingerprint" ~ '^[0-9a-f]{64}$'
            AND "eventType" <> 'REACTION_REPORTED')
    );

CREATE UNIQUE INDEX "BloodTransfusionEvent_hospitalId_requestKey_key"
    ON "BloodTransfusionEvent"("hospitalId", "requestKey");
