-- CreateEnum
CREATE TYPE "FraudRuleType" AS ENUM ('DUPLICATE_CLAIM', 'AMOUNT_OUTLIER', 'OVERUTILIZATION', 'SERVICE_FREQUENCY', 'SETTLEMENT_DELAY');

-- CreateEnum
CREATE TYPE "FraudSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "FraudAlertStatus" AS ENUM ('OPEN', 'UNDER_INVESTIGATION', 'CONFIRMED_FRAUD', 'FALSE_POSITIVE', 'RESOLVED');

-- CreateTable
CREATE TABLE "FraudAlert" (
    "id" SERIAL NOT NULL,
    "alertCode" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "ruleType" "FraudRuleType" NOT NULL,
    "severity" "FraudSeverity" NOT NULL,
    "status" "FraudAlertStatus" NOT NULL DEFAULT 'OPEN',
    "riskScore" INTEGER NOT NULL,
    "providerOrgId" INTEGER,
    "payerOrgId" INTEGER,
    "policyId" INTEGER,
    "claimEnvelopeId" INTEGER,
    "batchId" INTEGER,
    "amountAtRisk" DECIMAL(19,3) NOT NULL,
    "summaryAr" TEXT NOT NULL,
    "summaryEn" TEXT NOT NULL,
    "evidenceJson" JSONB NOT NULL,
    "assignedToUserId" INTEGER,
    "resolutionNotes" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FraudAlert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FraudAlert_riskScore_check" CHECK ("riskScore" >= 0 AND "riskScore" <= 100),
    CONSTRAINT "FraudAlert_amountAtRisk_check" CHECK ("amountAtRisk" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "FraudAlert_alertCode_key" ON "FraudAlert"("alertCode");

-- CreateIndex
CREATE UNIQUE INDEX "FraudAlert_dedupeKey_key" ON "FraudAlert"("dedupeKey");

-- CreateIndex
CREATE INDEX "FraudAlert_status_severity_createdAt_idx" ON "FraudAlert"("status", "severity", "createdAt");

-- CreateIndex
CREATE INDEX "FraudAlert_ruleType_createdAt_idx" ON "FraudAlert"("ruleType", "createdAt");

-- CreateIndex
CREATE INDEX "FraudAlert_providerOrgId_status_idx" ON "FraudAlert"("providerOrgId", "status");

-- CreateIndex
CREATE INDEX "FraudAlert_payerOrgId_status_idx" ON "FraudAlert"("payerOrgId", "status");

-- AddForeignKey
ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_claimEnvelopeId_fkey" FOREIGN KEY ("claimEnvelopeId") REFERENCES "ClaimEnvelope"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClaimBatchEnvelope"("id") ON DELETE SET NULL ON UPDATE CASCADE;
