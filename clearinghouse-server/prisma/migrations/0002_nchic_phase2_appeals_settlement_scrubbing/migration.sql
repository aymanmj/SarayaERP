-- CreateEnum
CREATE TYPE "AppealStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SettlementChannel" AS ENUM ('RTGS', 'SWIFT', 'LOCAL_CLEARING', 'BANK_TRANSFER');

-- CreateTable
CREATE TABLE "ClaimAppeal" (
    "id" SERIAL NOT NULL,
    "appealNumber" TEXT NOT NULL,
    "externalAppealId" TEXT NOT NULL,
    "claimEnvelopeId" INTEGER NOT NULL,
    "batchId" INTEGER NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "policyId" INTEGER NOT NULL,
    "disputedAmount" DECIMAL(19,3) NOT NULL,
    "approvedDeltaAmount" DECIMAL(19,3),
    "justification" TEXT NOT NULL,
    "supportingDocRefs" JSONB,
    "status" "AppealStatus" NOT NULL DEFAULT 'SUBMITTED',
    "decisionReason" TEXT,
    "decidedByUserId" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "fhirResponsePayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimAppeal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementDisbursement" (
    "id" SERIAL NOT NULL,
    "disbursementNumber" TEXT NOT NULL,
    "batchId" INTEGER NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "grossApprovedAmount" DECIMAL(19,3) NOT NULL,
    "clearingFeeAmount" DECIMAL(19,3) NOT NULL,
    "netPayableAmount" DECIMAL(19,3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'LYD',
    "paymentChannel" "SettlementChannel" NOT NULL DEFAULT 'BANK_TRANSFER',
    "bankTransferRef" TEXT NOT NULL,
    "valueDate" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "settledByUserId" INTEGER,
    "settledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fhirPaymentReconciliation" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SettlementDisbursement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimAppeal_appealNumber_key" ON "ClaimAppeal"("appealNumber");

-- CreateIndex
CREATE INDEX "ClaimAppeal_payerOrgId_status_idx" ON "ClaimAppeal"("payerOrgId", "status");

-- CreateIndex
CREATE INDEX "ClaimAppeal_claimEnvelopeId_status_idx" ON "ClaimAppeal"("claimEnvelopeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimAppeal_providerOrgId_externalAppealId_key" ON "ClaimAppeal"("providerOrgId", "externalAppealId");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementDisbursement_disbursementNumber_key" ON "SettlementDisbursement"("disbursementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementDisbursement_batchId_key" ON "SettlementDisbursement"("batchId");

-- CreateIndex
CREATE INDEX "SettlementDisbursement_payerOrgId_valueDate_idx" ON "SettlementDisbursement"("payerOrgId", "valueDate");

-- CreateIndex
CREATE INDEX "SettlementDisbursement_providerOrgId_valueDate_idx" ON "SettlementDisbursement"("providerOrgId", "valueDate");

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_claimEnvelopeId_fkey" FOREIGN KEY ("claimEnvelopeId") REFERENCES "ClaimEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClaimBatchEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAppeal" ADD CONSTRAINT "ClaimAppeal_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementDisbursement" ADD CONSTRAINT "SettlementDisbursement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClaimBatchEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementDisbursement" ADD CONSTRAINT "SettlementDisbursement_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementDisbursement" ADD CONSTRAINT "SettlementDisbursement_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementDisbursement" ADD CONSTRAINT "SettlementDisbursement_settledByUserId_fkey" FOREIGN KEY ("settledByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
