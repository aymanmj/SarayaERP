-- OB-Wave 3 (MedITEX / IDEAS Fertility & Dual-Witness CryoBank Suite):
-- IVF stimulation/OHSS/trigger/clinical-pregnancy tracking,
-- Gardner grading & PGT fields on EmbryoRecord,
-- Dual-Witness 4-eyes custody & annual storage expiry on CryoItem.

-- AlterTable: IVFCycle
ALTER TABLE "IVFCycle"
  ADD COLUMN "stimulationDays" INTEGER,
  ADD COLUMN "triggerDrug" VARCHAR(120),
  ADD COLUMN "triggerDate" TIMESTAMP(3),
  ADD COLUMN "ohssRiskLevel" VARCHAR(16),
  ADD COLUMN "follicleMonitoringJson" JSONB,
  ADD COLUMN "clinicalPregnancyConfirmed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "fetalHeartbeatCount" INTEGER;

-- AlterTable: EmbryoRecord
ALTER TABLE "EmbryoRecord"
  ADD COLUMN "gardnerGrade" VARCHAR(16),
  ADD COLUMN "pgtResult" VARCHAR(24),
  ADD COLUMN "biopsyDone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "cryoItemId" INTEGER;

-- AlterTable: CryoItem
ALTER TABLE "CryoItem"
  ADD COLUMN "frozenById" INTEGER,
  ADD COLUMN "freezeWitnessId" INTEGER,
  ADD COLUMN "thawedById" INTEGER,
  ADD COLUMN "thawWitnessId" INTEGER,
  ADD COLUMN "discardedById" INTEGER,
  ADD COLUMN "discardWitnessId" INTEGER,
  ADD COLUMN "discardedAt" TIMESTAMP(3),
  ADD COLUMN "discardReason" VARCHAR(500),
  ADD COLUMN "witnessSignatureHash" VARCHAR(64),
  ADD COLUMN "storageExpiresAt" TIMESTAMP(3),
  ADD COLUMN "renewalCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastRenewedAt" TIMESTAMP(3),
  ADD COLUMN "lastRenewedById" INTEGER,
  ADD COLUMN "consentReference" VARCHAR(120);

-- CreateIndex
CREATE INDEX "CryoItem_status_storageExpiresAt_idx" ON "CryoItem"("status", "storageExpiresAt");

-- AddForeignKey
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_frozenById_fkey" FOREIGN KEY ("frozenById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_freezeWitnessId_fkey" FOREIGN KEY ("freezeWitnessId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_thawedById_fkey" FOREIGN KEY ("thawedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_thawWitnessId_fkey" FOREIGN KEY ("thawWitnessId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_discardedById_fkey" FOREIGN KEY ("discardedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_discardWitnessId_fkey" FOREIGN KEY ("discardWitnessId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CryoItem" ADD CONSTRAINT "CryoItem_lastRenewedById_fkey" FOREIGN KEY ("lastRenewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
