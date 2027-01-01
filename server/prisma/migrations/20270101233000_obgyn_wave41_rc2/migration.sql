ALTER TABLE "DeliveryAdmission" ADD COLUMN "billingPlan" JSONB,
 ADD COLUMN "billingInvoiceId" INTEGER, ADD COLUMN "billingAttempts" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "billingLastAttemptAt" TIMESTAMP(3), ADD COLUMN "billingFailure" TEXT;
CREATE UNIQUE INDEX "DeliveryAdmission_billingInvoiceId_key" ON "DeliveryAdmission"("billingInvoiceId");
CREATE INDEX "DeliveryAdmission_billingIssue_id_idx" ON "DeliveryAdmission"("billingIssue","id");
ALTER TABLE "DeliveryAdmission" ADD CONSTRAINT "DeliveryAdmission_billingInvoiceId_fkey"
 FOREIGN KEY ("billingInvoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ObSafetyAlert" ADD COLUMN "routingStatus" TEXT NOT NULL DEFAULT 'PENDING';
CREATE INDEX "ObSafetyAlert_hospitalId_routingStatus_acknowledgedAt_idx"
 ON "ObSafetyAlert"("hospitalId","routingStatus","acknowledgedAt");

-- Historical failures have no immutable price snapshot. Do not guess past CS history.
UPDATE "DeliveryAdmission" SET "billingFailure"='LEGACY_REVIEW' WHERE "billingIssue" IS NOT NULL;
-- Globally unique codes require a site suffix. Never activate a price on behalf of a hospital.
INSERT INTO "ServiceItem" ("hospitalId","code","name","type","defaultPrice","isActive","isBillable")
SELECT h.id, c.code || '_H' || h.id, c.label, 'PROCEDURE', 0, false, true
FROM "Hospital" h CROSS JOIN (VALUES
 ('NVD_PKG', 'ولادة طبيعية'),
 ('NVD_ASSIST_PKG', 'ولادة مساعدة'),
 ('CS_EMERG_PKG', 'قيصرية طارئة'),
 ('CS_FIRST_PKG', 'قيصرية أولى'),
 ('CS_REPEAT_PKG', 'قيصرية متكررة'),
 ('VBAC_PKG', 'ولادة طبيعية بعد قيصرية'),
 ('EPIDURAL_PKG', 'تخدير فوق الجافية'),
 ('CRYO_RENEWAL_YEARLY', 'تجديد التخزين السنوي')
) AS c(code,label)
WHERE NOT EXISTS (SELECT 1 FROM "ServiceItem" s WHERE s."hospitalId"=h.id AND s.code=c.code)
ON CONFLICT ("code") DO NOTHING;
