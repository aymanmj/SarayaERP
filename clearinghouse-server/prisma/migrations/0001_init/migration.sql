-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('PROVIDER', 'PAYER', 'CLEARINGHOUSE_OPERATOR', 'REGULATOR');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('PROVIDER_BILLER', 'PROVIDER_ADMIN', 'PAYER_REVIEWER', 'PAYER_DIRECTOR', 'OPERATOR_ADMIN', 'REGULATOR_AUDITOR');

-- CreateEnum
CREATE TYPE "PayerType" AS ENUM ('PRIVATE_INSURER', 'PUBLIC_FUND');

-- CreateEnum
CREATE TYPE "HisVendor" AS ENUM ('SARAYA_ERP', 'EXTERNAL_HIS');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PolicyStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PreAuthStatus" AS ENUM ('PENDING', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('RECEIVED', 'VALIDATED', 'ROUTED_TO_PAYER', 'ADJUDICATED', 'SETTLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ClaimEnvelopeStatus" AS ENUM ('RECEIVED', 'VALIDATED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'DELIVERED', 'RETRY_SCHEDULED', 'DEAD_LETTER');

-- CreateTable
CREATE TABLE "ProviderOrganization" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "hisVendor" "HisVendor" NOT NULL,
    "licenseNumber" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "mtlsSubjectDn" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderOrganization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayerOrganization" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "payerType" "PayerType" NOT NULL,
    "licenseNumber" TEXT NOT NULL,
    "webhookUrl" TEXT,
    "mtlsSubjectDn" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayerOrganization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkContract" (
    "id" SERIAL NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "contractCode" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3) NOT NULL,
    "clearingFeeRate" DECIMAL(19,6) NOT NULL DEFAULT 0,
    "defaultCopayRate" DECIMAL(19,6) NOT NULL DEFAULT 0,
    "status" "ContractStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClearinghouseUser" (
    "id" SERIAL NOT NULL,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "actorType" "ActorType" NOT NULL,
    "role" "UserRole" NOT NULL,
    "providerOrgId" INTEGER,
    "payerOrgId" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClearinghouseUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationClient" (
    "id" SERIAL NOT NULL,
    "clientId" TEXT NOT NULL,
    "actorType" "ActorType" NOT NULL,
    "providerOrgId" INTEGER,
    "payerOrgId" INTEGER,
    "clientSecretHash" TEXT NOT NULL,
    "hmacSigningSecret" TEXT NOT NULL,
    "mtlsSubjectDn" TEXT,
    "allowedScopes" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "rotatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NationalBeneficiaryPolicy" (
    "id" SERIAL NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "nationalId" TEXT NOT NULL,
    "globalPatientId" TEXT NOT NULL,
    "memberNumber" TEXT NOT NULL,
    "policyNumber" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "beneficiaryName" TEXT NOT NULL,
    "annualLimit" DECIMAL(19,3) NOT NULL,
    "copayPercent" DECIMAL(19,6) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'LYD',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3) NOT NULL,
    "status" "PolicyStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NationalBeneficiaryPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NationalCoverageLedger" (
    "id" SERIAL NOT NULL,
    "policyId" INTEGER NOT NULL,
    "usedAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "reservedAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "settledAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NationalCoverageLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoverageReservation" (
    "id" SERIAL NOT NULL,
    "policyId" INTEGER NOT NULL,
    "preAuthCaseId" INTEGER NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "amount" DECIMAL(19,3) NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "CoverageReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PreAuthCase" (
    "id" SERIAL NOT NULL,
    "caseNumber" TEXT NOT NULL,
    "externalRequestId" TEXT NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "contractId" INTEGER NOT NULL,
    "policyId" INTEGER NOT NULL,
    "sourceSystem" "HisVendor" NOT NULL,
    "externalRefId" TEXT,
    "serviceCode" TEXT NOT NULL,
    "serviceDescription" TEXT NOT NULL,
    "icd10Code" TEXT NOT NULL,
    "clinicalJustification" TEXT NOT NULL,
    "requestedAmount" DECIMAL(19,3) NOT NULL,
    "approvedAmount" DECIMAL(19,3),
    "patientCopayAmount" DECIMAL(19,3),
    "currency" TEXT NOT NULL DEFAULT 'LYD',
    "status" "PreAuthStatus" NOT NULL DEFAULT 'PENDING',
    "decisionReason" TEXT,
    "decidedByUserId" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "fhirClaimPayload" JSONB NOT NULL,
    "fhirResponsePayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PreAuthCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimBatchEnvelope" (
    "id" SERIAL NOT NULL,
    "batchNumber" TEXT NOT NULL,
    "externalBatchId" TEXT NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "contractId" INTEGER NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'RECEIVED',
    "claimCount" INTEGER NOT NULL,
    "totalClaimedAmount" DECIMAL(19,3) NOT NULL,
    "totalApprovedAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "totalRejectedAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "clearingFeeAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'LYD',
    "fhirBundlePayload" JSONB NOT NULL,
    "fhirBundleSha256" TEXT NOT NULL,
    "adjudicatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimBatchEnvelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimEnvelope" (
    "id" SERIAL NOT NULL,
    "batchId" INTEGER NOT NULL,
    "claimNumber" TEXT NOT NULL,
    "externalClaimId" TEXT NOT NULL,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "policyId" INTEGER NOT NULL,
    "preAuthCaseId" INTEGER,
    "icd10Code" TEXT NOT NULL,
    "serviceCodes" JSONB NOT NULL,
    "claimedAmount" DECIMAL(19,3) NOT NULL,
    "approvedAmount" DECIMAL(19,3),
    "patientCopayAmount" DECIMAL(19,3),
    "status" "ClaimEnvelopeStatus" NOT NULL DEFAULT 'RECEIVED',
    "adjudicationReason" TEXT,
    "denialCode" TEXT,
    "fhirClaimResource" JSONB NOT NULL,
    "fhirClaimResponseResource" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimEnvelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxDelivery" (
    "id" SERIAL NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "targetActorType" "ActorType" NOT NULL,
    "targetOrgId" INTEGER NOT NULL,
    "eventType" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "hmacSignature" TEXT NOT NULL,
    "payloadSha256" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHttpStatus" INTEGER,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutboxDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChainedAuditLog" (
    "id" SERIAL NOT NULL,
    "actorType" "ActorType" NOT NULL,
    "actorUserId" INTEGER,
    "actorClientId" TEXT,
    "providerOrgId" INTEGER,
    "payerOrgId" INTEGER,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" INTEGER NOT NULL,
    "details" JSONB NOT NULL,
    "prevHash" TEXT NOT NULL,
    "entryHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChainedAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProviderOrganization_code_key" ON "ProviderOrganization"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PayerOrganization_code_key" ON "PayerOrganization"("code");

-- CreateIndex
CREATE UNIQUE INDEX "NetworkContract_contractCode_key" ON "NetworkContract"("contractCode");

-- CreateIndex
CREATE INDEX "NetworkContract_providerOrgId_payerOrgId_status_idx" ON "NetworkContract"("providerOrgId", "payerOrgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClearinghouseUser_username_key" ON "ClearinghouseUser"("username");

-- CreateIndex
CREATE UNIQUE INDEX "ClearinghouseUser_email_key" ON "ClearinghouseUser"("email");

-- CreateIndex
CREATE INDEX "ClearinghouseUser_actorType_providerOrgId_payerOrgId_idx" ON "ClearinghouseUser"("actorType", "providerOrgId", "payerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationClient_clientId_key" ON "IntegrationClient"("clientId");

-- CreateIndex
CREATE INDEX "IntegrationClient_actorType_providerOrgId_payerOrgId_idx" ON "IntegrationClient"("actorType", "providerOrgId", "payerOrgId");

-- CreateIndex
CREATE INDEX "NationalBeneficiaryPolicy_nationalId_payerOrgId_idx" ON "NationalBeneficiaryPolicy"("nationalId", "payerOrgId");

-- CreateIndex
CREATE INDEX "NationalBeneficiaryPolicy_globalPatientId_payerOrgId_idx" ON "NationalBeneficiaryPolicy"("globalPatientId", "payerOrgId");

-- CreateIndex
CREATE UNIQUE INDEX "NationalBeneficiaryPolicy_payerOrgId_policyNumber_memberNum_key" ON "NationalBeneficiaryPolicy"("payerOrgId", "policyNumber", "memberNumber");

-- CreateIndex
CREATE UNIQUE INDEX "NationalCoverageLedger_policyId_key" ON "NationalCoverageLedger"("policyId");

-- CreateIndex
CREATE UNIQUE INDEX "CoverageReservation_preAuthCaseId_key" ON "CoverageReservation"("preAuthCaseId");

-- CreateIndex
CREATE INDEX "CoverageReservation_policyId_status_idx" ON "CoverageReservation"("policyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PreAuthCase_caseNumber_key" ON "PreAuthCase"("caseNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PreAuthCase_externalRequestId_key" ON "PreAuthCase"("externalRequestId");

-- CreateIndex
CREATE INDEX "PreAuthCase_payerOrgId_status_idx" ON "PreAuthCase"("payerOrgId", "status");

-- CreateIndex
CREATE INDEX "PreAuthCase_providerOrgId_status_idx" ON "PreAuthCase"("providerOrgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimBatchEnvelope_batchNumber_key" ON "ClaimBatchEnvelope"("batchNumber");

-- CreateIndex
CREATE INDEX "ClaimBatchEnvelope_payerOrgId_status_idx" ON "ClaimBatchEnvelope"("payerOrgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimBatchEnvelope_providerOrgId_externalBatchId_key" ON "ClaimBatchEnvelope"("providerOrgId", "externalBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimEnvelope_claimNumber_key" ON "ClaimEnvelope"("claimNumber");

-- CreateIndex
CREATE INDEX "ClaimEnvelope_batchId_status_idx" ON "ClaimEnvelope"("batchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimEnvelope_providerOrgId_externalClaimId_key" ON "ClaimEnvelope"("providerOrgId", "externalClaimId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxDelivery_deliveryId_key" ON "OutboxDelivery"("deliveryId");

-- CreateIndex
CREATE INDEX "OutboxDelivery_status_nextAttemptAt_idx" ON "OutboxDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChainedAuditLog_entryHash_key" ON "ChainedAuditLog"("entryHash");

-- CreateIndex
CREATE INDEX "ChainedAuditLog_createdAt_idx" ON "ChainedAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "ChainedAuditLog_entityType_entityId_idx" ON "ChainedAuditLog"("entityType", "entityId");

-- AddForeignKey
ALTER TABLE "NetworkContract" ADD CONSTRAINT "NetworkContract_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkContract" ADD CONSTRAINT "NetworkContract_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClearinghouseUser" ADD CONSTRAINT "ClearinghouseUser_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClearinghouseUser" ADD CONSTRAINT "ClearinghouseUser_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationClient" ADD CONSTRAINT "IntegrationClient_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationClient" ADD CONSTRAINT "IntegrationClient_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NationalBeneficiaryPolicy" ADD CONSTRAINT "NationalBeneficiaryPolicy_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NationalCoverageLedger" ADD CONSTRAINT "NationalCoverageLedger_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageReservation" ADD CONSTRAINT "CoverageReservation_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageReservation" ADD CONSTRAINT "CoverageReservation_preAuthCaseId_fkey" FOREIGN KEY ("preAuthCaseId") REFERENCES "PreAuthCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageReservation" ADD CONSTRAINT "CoverageReservation_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageReservation" ADD CONSTRAINT "CoverageReservation_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAuthCase" ADD CONSTRAINT "PreAuthCase_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAuthCase" ADD CONSTRAINT "PreAuthCase_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAuthCase" ADD CONSTRAINT "PreAuthCase_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "NetworkContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAuthCase" ADD CONSTRAINT "PreAuthCase_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAuthCase" ADD CONSTRAINT "PreAuthCase_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimBatchEnvelope" ADD CONSTRAINT "ClaimBatchEnvelope_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimBatchEnvelope" ADD CONSTRAINT "ClaimBatchEnvelope_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimBatchEnvelope" ADD CONSTRAINT "ClaimBatchEnvelope_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "NetworkContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEnvelope" ADD CONSTRAINT "ClaimEnvelope_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClaimBatchEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEnvelope" ADD CONSTRAINT "ClaimEnvelope_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEnvelope" ADD CONSTRAINT "ClaimEnvelope_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEnvelope" ADD CONSTRAINT "ClaimEnvelope_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "NationalBeneficiaryPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEnvelope" ADD CONSTRAINT "ClaimEnvelope_preAuthCaseId_fkey" FOREIGN KEY ("preAuthCaseId") REFERENCES "PreAuthCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;
