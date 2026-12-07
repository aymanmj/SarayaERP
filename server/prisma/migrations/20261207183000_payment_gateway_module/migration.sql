-- CreateEnum
CREATE TYPE "PaymentGatewayProvider" AS ENUM ('SANDBOX_MOCK', 'PLUTU', 'DPAY', 'TLYNC');

-- CreateEnum
CREATE TYPE "PaymentGatewayMode" AS ENUM ('SANDBOX', 'LIVE');

-- CreateEnum
CREATE TYPE "PaymentFlowType" AS ENUM ('OTP_2STEP', 'REDIRECT');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('PENDING', 'AWAITING_OTP', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "TenantPaymentConfig" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "provider" "PaymentGatewayProvider" NOT NULL,
    "mode" "PaymentGatewayMode" NOT NULL DEFAULT 'SANDBOX',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "encryptedCredentials" TEXT NOT NULL,
    "credentialsMask" VARCHAR(255),
    "enabledMethods" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "settlementBankAccountId" INTEGER,
    "createdById" INTEGER,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantPaymentConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTransaction" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "invoiceId" INTEGER NOT NULL,
    "paymentId" INTEGER,
    "configId" INTEGER NOT NULL,
    "provider" "PaymentGatewayProvider" NOT NULL,
    "methodCode" VARCHAR(64) NOT NULL,
    "flowType" "PaymentFlowType" NOT NULL,
    "amount" DECIMAL(18,3) NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'LYD',
    "status" "PaymentTransactionStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "providerSessionId" VARCHAR(191),
    "gatewayReference" VARCHAR(191),
    "checkoutUrl" VARCHAR(1024),
    "failureCode" VARCHAR(64),
    "failureReason" VARCHAR(500),
    "initiatedByUserId" INTEGER,
    "initiatedByPatientId" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "rawWebhookPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TenantPaymentConfig_hospitalId_isActive_idx" ON "TenantPaymentConfig"("hospitalId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "TenantPaymentConfig_hospitalId_provider_key" ON "TenantPaymentConfig"("hospitalId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_paymentId_key" ON "PaymentTransaction"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_idempotencyKey_key" ON "PaymentTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaymentTransaction_hospitalId_invoiceId_status_idx" ON "PaymentTransaction"("hospitalId", "invoiceId", "status");

-- CreateIndex
CREATE INDEX "PaymentTransaction_status_createdAt_idx" ON "PaymentTransaction"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentTransaction_configId_idx" ON "PaymentTransaction"("configId");

-- CreateIndex
CREATE INDEX "PaymentTransaction_providerSessionId_idx" ON "PaymentTransaction"("providerSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_hospitalId_provider_gatewayReference_key" ON "PaymentTransaction"("hospitalId", "provider", "gatewayReference");

-- AddForeignKey
ALTER TABLE "TenantPaymentConfig" ADD CONSTRAINT "TenantPaymentConfig_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TenantPaymentConfig" ADD CONSTRAINT "TenantPaymentConfig_settlementBankAccountId_fkey" FOREIGN KEY ("settlementBankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_configId_fkey" FOREIGN KEY ("configId") REFERENCES "TenantPaymentConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_initiatedByUserId_fkey" FOREIGN KEY ("initiatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_initiatedByPatientId_fkey" FOREIGN KEY ("initiatedByPatientId") REFERENCES "Patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;
