-- OB-Wave 2 (Epic Stork Clinical Suite):
-- Ultrasound biometry & GDM screening + CDSS snapshot on AntenatalVisit,
-- Auto-NICU encounter linkage on BabyProfile,
-- WHO Labor Partogram (PartogramEntry) and Postnatal Care (PostnatalVisit).

-- AlterTable: AntenatalVisit
ALTER TABLE "AntenatalVisit"
  ADD COLUMN "bpdMm" DECIMAL(5,1),
  ADD COLUMN "hcMm" DECIMAL(5,1),
  ADD COLUMN "acMm" DECIMAL(5,1),
  ADD COLUMN "flMm" DECIMAL(5,1),
  ADD COLUMN "efwGrams" INTEGER,
  ADD COLUMN "afiCm" DECIMAL(4,1),
  ADD COLUMN "placentaPosition" VARCHAR(48),
  ADD COLUMN "fastingGlucoseMgDl" DECIMAL(5,1),
  ADD COLUMN "ogtt2hMgDl" DECIMAL(5,1),
  ADD COLUMN "cdssAlertsJson" JSONB;

-- AlterTable: BabyProfile
ALTER TABLE "BabyProfile"
  ADD COLUMN "nicuEncounterId" INTEGER;

-- CreateTable: PartogramEntry
CREATE TABLE "PartogramEntry" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "encounterId" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" INTEGER NOT NULL,
    "cervicalDilationCm" DECIMAL(3,1) NOT NULL,
    "fetalStation" INTEGER,
    "fetalHeartRate" INTEGER,
    "contractionsPer10Min" INTEGER,
    "contractionDurationSec" INTEGER,
    "amnioticFluid" VARCHAR(24),
    "molding" VARCHAR(16),
    "maternalBpSys" INTEGER,
    "maternalBpDia" INTEGER,
    "maternalPulse" INTEGER,
    "maternalTempC" DECIMAL(4,1),
    "oxytocinMuPerMin" DECIMAL(5,1),
    "notes" VARCHAR(500),

    CONSTRAINT "PartogramEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PostnatalVisit
CREATE TABLE "PostnatalVisit" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "deliveryAdmissionId" INTEGER NOT NULL,
    "visitDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "daysPostpartum" INTEGER NOT NULL,
    "recordedById" INTEGER NOT NULL,
    "bloodPressureSys" INTEGER,
    "bloodPressureDia" INTEGER,
    "temperatureC" DECIMAL(4,1),
    "pulse" INTEGER,
    "uterineInvolution" VARCHAR(32),
    "lochiaStatus" VARCHAR(32),
    "incisionStatus" VARCHAR(32),
    "breastfeedingStatus" VARCHAR(32),
    "edinburghDepressionScore" INTEGER,
    "hemorrhageAlert" BOOLEAN NOT NULL DEFAULT false,
    "sepsisAlert" BOOLEAN NOT NULL DEFAULT false,
    "cdssAlertsJson" JSONB,
    "notes" VARCHAR(1000),

    CONSTRAINT "PostnatalVisit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PartogramEntry_hospitalId_encounterId_recordedAt_idx" ON "PartogramEntry"("hospitalId", "encounterId", "recordedAt");

-- CreateIndex
CREATE INDEX "PostnatalVisit_hospitalId_deliveryAdmissionId_visitDate_idx" ON "PostnatalVisit"("hospitalId", "deliveryAdmissionId", "visitDate");

-- AddForeignKey
ALTER TABLE "PartogramEntry" ADD CONSTRAINT "PartogramEntry_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartogramEntry" ADD CONSTRAINT "PartogramEntry_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartogramEntry" ADD CONSTRAINT "PartogramEntry_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostnatalVisit" ADD CONSTRAINT "PostnatalVisit_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostnatalVisit" ADD CONSTRAINT "PostnatalVisit_deliveryAdmissionId_fkey" FOREIGN KEY ("deliveryAdmissionId") REFERENCES "DeliveryAdmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostnatalVisit" ADD CONSTRAINT "PostnatalVisit_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
