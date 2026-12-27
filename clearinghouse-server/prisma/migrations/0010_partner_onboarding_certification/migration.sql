-- CreateEnum
CREATE TYPE "OnboardingStatus" AS ENUM ('SUBMITTED', 'IN_CONFORMANCE', 'CERTIFIED', 'REJECTED', 'RECERTIFICATION_REQUIRED');

-- CreateEnum
CREATE TYPE "ConformanceRunStatus" AS ENUM ('PASSED', 'FAILED');

-- CreateTable
CREATE TABLE "PartnerOnboardingApplication" (
    "id" SERIAL NOT NULL,
    "applicationNumber" TEXT NOT NULL,
    "partnerType" "ActorType" NOT NULL,
    "organizationCode" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "hisVendorName" TEXT NOT NULL,
    "licenseNumber" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "mtlsSubjectDn" TEXT,
    "targetIgVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "status" "OnboardingStatus" NOT NULL DEFAULT 'SUBMITTED',
    "certifiedIgVersion" TEXT,
    "certificateNumber" TEXT,
    "certifiedAt" TIMESTAMP(3),
    "recertificationDueAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "providerOrgId" INTEGER,
    "payerOrgId" INTEGER,
    "reviewedByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerOnboardingApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConformanceTestRun" (
    "id" SERIAL NOT NULL,
    "runCode" TEXT NOT NULL,
    "applicationId" INTEGER NOT NULL,
    "igVersion" TEXT NOT NULL,
    "status" "ConformanceRunStatus" NOT NULL,
    "totalChecks" INTEGER NOT NULL,
    "passedChecks" INTEGER NOT NULL,
    "failedChecks" INTEGER NOT NULL,
    "checksJson" JSONB NOT NULL,
    "executedByActor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConformanceTestRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerOnboardingApplication_applicationNumber_key" ON "PartnerOnboardingApplication"("applicationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerOnboardingApplication_certificateNumber_key" ON "PartnerOnboardingApplication"("certificateNumber");

-- CreateIndex
CREATE INDEX "PartnerOnboardingApplication_status_createdAt_idx" ON "PartnerOnboardingApplication"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PartnerOnboardingApplication_organizationCode_idx" ON "PartnerOnboardingApplication"("organizationCode");

-- CreateIndex
CREATE UNIQUE INDEX "ConformanceTestRun_runCode_key" ON "ConformanceTestRun"("runCode");

-- CreateIndex
CREATE INDEX "ConformanceTestRun_applicationId_createdAt_idx" ON "ConformanceTestRun"("applicationId", "createdAt");

-- AddForeignKey
ALTER TABLE "PartnerOnboardingApplication" ADD CONSTRAINT "PartnerOnboardingApplication_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerOnboardingApplication" ADD CONSTRAINT "PartnerOnboardingApplication_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConformanceTestRun" ADD CONSTRAINT "ConformanceTestRun_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "PartnerOnboardingApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
