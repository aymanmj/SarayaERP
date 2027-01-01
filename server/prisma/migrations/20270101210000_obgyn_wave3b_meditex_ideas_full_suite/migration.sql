-- OB-Wave 3B + Immediate Gaps + Advanced OB-GYN Suite:
-- Epidural billing flag & ConsentForm linkage on DeliveryAdmission,
-- ConsentForm linkage on IVFCycle & CryoItem,
-- Barcode witnessing, adapter mode & renewal invoice linkage on CryoItem,
-- CTG Telemetry model (ACOG Category I/II/III).

-- AlterTable: DeliveryAdmission
ALTER TABLE "DeliveryAdmission"
  ADD COLUMN "epiduralGiven" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "consentFormId" INTEGER;

-- AlterTable: IVFCycle
ALTER TABLE "IVFCycle"
  ADD COLUMN "consentFormId" INTEGER;

-- AlterTable: CryoItem
ALTER TABLE "CryoItem"
  ADD COLUMN "barcodeCode" VARCHAR(64),
  ADD COLUMN "witnessVerificationMode" VARCHAR(24) NOT NULL DEFAULT 'MANUAL_4_EYES',
  ADD COLUMN "consentFormId" INTEGER,
  ADD COLUMN "lastRenewalInvoiceId" INTEGER,
  ADD COLUMN "lastRenewalAmount" DECIMAL(18,3);

CREATE UNIQUE INDEX "CryoItem_barcodeCode_key" ON "CryoItem"("barcodeCode");

-- CreateTable: CtgTelemetryPoint
CREATE TABLE "CtgTelemetryPoint" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "encounterId" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "baselineFhrBpm" INTEGER NOT NULL,
    "variabilityBpm" INTEGER,
    "accelerations" INTEGER,
    "decelerationType" VARCHAR(24),
    "uterineTocometry" INTEGER,
    "deviceSource" VARCHAR(64),
    "category" VARCHAR(16) NOT NULL DEFAULT 'CATEGORY_I',
    "recordedById" INTEGER,

    CONSTRAINT "CtgTelemetryPoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CtgTelemetryPoint_hospitalId_encounterId_recordedAt_idx" ON "CtgTelemetryPoint"("hospitalId", "encounterId", "recordedAt");

-- AddForeignKey
ALTER TABLE "CtgTelemetryPoint" ADD CONSTRAINT "CtgTelemetryPoint_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CtgTelemetryPoint" ADD CONSTRAINT "CtgTelemetryPoint_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CtgTelemetryPoint" ADD CONSTRAINT "CtgTelemetryPoint_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
