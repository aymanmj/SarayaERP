-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ConsentFormType" ADD VALUE 'OB_DELIVERY';
ALTER TYPE "ConsentFormType" ADD VALUE 'IVF';
ALTER TYPE "ConsentFormType" ADD VALUE 'CRYO_FREEZE';
ALTER TYPE "ConsentFormType" ADD VALUE 'CRYO_THAW';
ALTER TYPE "ConsentFormType" ADD VALUE 'CRYO_DISCARD';

-- AlterTable
ALTER TABLE "DeliveryAdmission" ADD COLUMN     "billingIssue" TEXT,
ADD COLUMN     "consentException" TEXT;

-- AlterTable
ALTER TABLE "CtgTelemetryPoint" ALTER COLUMN "category" SET DEFAULT 'INCOMPLETE';

-- AlterTable
ALTER TABLE "CryoItem" ADD COLUMN     "custodyVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "IVFCycle" ADD COLUMN     "monitoringVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ConsentForm" ADD COLUMN     "usedAt" TIMESTAMP(3),
ADD COLUMN     "validUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CryoRequest" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "patientId" INTEGER NOT NULL,
    "itemId" INTEGER,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "performerId" INTEGER NOT NULL,
    "witnessId" INTEGER NOT NULL,
    "consentId" INTEGER NOT NULL,
    "barcode" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),

    CONSTRAINT "CryoRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CryoRenewal" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "itemId" INTEGER NOT NULL,
    "requestId" TEXT NOT NULL,
    "years" INTEGER NOT NULL,
    "invoiceId" INTEGER NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CryoRenewal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ObSafetyAlert" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "encounterId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "assigneeId" INTEGER NOT NULL,
    "departmentId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttempt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" INTEGER,
    "recipients" INTEGER[] DEFAULT ARRAY[]::INTEGER[],

    CONSTRAINT "ObSafetyAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CryoRequest_hospitalId_witnessId_expiresAt_idx" ON "CryoRequest"("hospitalId", "witnessId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CryoRenewal_invoiceId_key" ON "CryoRenewal"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "CryoRenewal_hospitalId_requestId_key" ON "CryoRenewal"("hospitalId", "requestId");

-- CreateIndex
CREATE INDEX "ObSafetyAlert_acknowledgedAt_nextAttempt_idx" ON "ObSafetyAlert"("acknowledgedAt", "nextAttempt");

-- CreateIndex
CREATE INDEX "ObSafetyAlert_hospitalId_encounterId_idx" ON "ObSafetyAlert"("hospitalId", "encounterId");
