-- AlterEnum
ALTER TYPE "OutboxStatus" ADD VALUE 'AWAITING_POLL';
ALTER TYPE "OutboxStatus" ADD VALUE 'ACKNOWLEDGED';

-- CreateEnum
CREATE TYPE "DeliveryMode" AS ENUM ('WEBHOOK', 'POLL_ONLY');

-- CreateEnum
CREATE TYPE "CommunicationStatus" AS ENUM ('OPEN', 'RESPONDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "CommunicationTargetType" AS ENUM ('PRE_AUTH', 'CLAIM', 'APPEAL');

-- CreateEnum
CREATE TYPE "PlatformInvoiceStatus" AS ENUM ('ISSUED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID');

-- AlterTable
ALTER TABLE "OutboxDelivery"
ADD COLUMN     "acknowledgedAt" TIMESTAMP(3),
ADD COLUMN     "acknowledgedBy" TEXT,
ADD COLUMN     "deliveryMode" "DeliveryMode" NOT NULL DEFAULT 'WEBHOOK',
ALTER COLUMN "targetUrl" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ClinicalCommunication" (
    "id" SERIAL NOT NULL,
    "communicationNumber" TEXT NOT NULL,
    "targetType" "CommunicationTargetType" NOT NULL,
    "preAuthCaseId" INTEGER,
    "claimEnvelopeId" INTEGER,
    "appealId" INTEGER,
    "providerOrgId" INTEGER NOT NULL,
    "payerOrgId" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "responseText" TEXT,
    "attachments" JSONB,
    "status" "CommunicationStatus" NOT NULL DEFAULT 'OPEN',
    "requestedByUserId" INTEGER,
    "respondedByUserId" INTEGER,
    "dueAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "fhirRequestResource" JSONB NOT NULL,
    "fhirResponseResource" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinicalCommunication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformBillingInvoice" (
    "id" SERIAL NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "billToActorType" "ActorType" NOT NULL,
    "payerOrgId" INTEGER,
    "providerOrgId" INTEGER,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "subscriptionFee" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "clearingFeeTotal" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "batchCount" INTEGER NOT NULL DEFAULT 0,
    "claimCount" INTEGER NOT NULL DEFAULT 0,
    "totalDue" DECIMAL(19,3) NOT NULL,
    "paidAmount" DECIMAL(19,3) NOT NULL DEFAULT 0,
    "balanceAmount" DECIMAL(19,3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'LYD',
    "status" "PlatformInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "paymentChannel" "SettlementChannel",
    "paymentReference" TEXT,
    "paidAt" TIMESTAMP(3),
    "notes" TEXT,
    "lineBreakdown" JSONB NOT NULL,
    "issuedByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformBillingInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClinicalCommunication_communicationNumber_key" ON "ClinicalCommunication"("communicationNumber");

-- CreateIndex
CREATE INDEX "ClinicalCommunication_payerOrgId_status_idx" ON "ClinicalCommunication"("payerOrgId", "status");

-- CreateIndex
CREATE INDEX "ClinicalCommunication_providerOrgId_status_idx" ON "ClinicalCommunication"("providerOrgId", "status");

-- CreateIndex
CREATE INDEX "ClinicalCommunication_claimEnvelopeId_idx" ON "ClinicalCommunication"("claimEnvelopeId");

-- CreateIndex
CREATE INDEX "ClinicalCommunication_preAuthCaseId_idx" ON "ClinicalCommunication"("preAuthCaseId");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformBillingInvoice_invoiceNumber_key" ON "PlatformBillingInvoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX "PlatformBillingInvoice_billToActorType_status_idx" ON "PlatformBillingInvoice"("billToActorType", "status");

-- CreateIndex
CREATE INDEX "PlatformBillingInvoice_payerOrgId_periodStart_idx" ON "PlatformBillingInvoice"("payerOrgId", "periodStart");

-- CreateIndex
CREATE INDEX "PlatformBillingInvoice_providerOrgId_periodStart_idx" ON "PlatformBillingInvoice"("providerOrgId", "periodStart");

-- CreateIndex
CREATE INDEX "OutboxDelivery_targetActorType_targetOrgId_status_idx" ON "OutboxDelivery"("targetActorType", "targetOrgId", "status");

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_preAuthCaseId_fkey" FOREIGN KEY ("preAuthCaseId") REFERENCES "PreAuthCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_claimEnvelopeId_fkey" FOREIGN KEY ("claimEnvelopeId") REFERENCES "ClaimEnvelope"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_appealId_fkey" FOREIGN KEY ("appealId") REFERENCES "ClaimAppeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClinicalCommunication" ADD CONSTRAINT "ClinicalCommunication_respondedByUserId_fkey" FOREIGN KEY ("respondedByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBillingInvoice" ADD CONSTRAINT "PlatformBillingInvoice_payerOrgId_fkey" FOREIGN KEY ("payerOrgId") REFERENCES "PayerOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBillingInvoice" ADD CONSTRAINT "PlatformBillingInvoice_providerOrgId_fkey" FOREIGN KEY ("providerOrgId") REFERENCES "ProviderOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformBillingInvoice" ADD CONSTRAINT "PlatformBillingInvoice_issuedByUserId_fkey" FOREIGN KEY ("issuedByUserId") REFERENCES "ClearinghouseUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
