-- Package 27.4: Multi-Channel Messaging Hub (Channels & Delivery Logs)

-- CreateEnum
CREATE TYPE "MessagingChannel" AS ENUM ('SMTP', 'TELEGRAM', 'SMS_HTTP', 'WHATSAPP_CLOUD');

-- CreateEnum
CREATE TYPE "MessageDeliveryStatus" AS ENUM ('PENDING', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "NotificationChannelConfig" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "channel" "MessagingChannel" NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "publicConfig" JSONB,
    "encryptedCredentials" TEXT,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationChannelConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDeliveryLog" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "channel" "MessagingChannel" NOT NULL,
    "recipient" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "eventType" TEXT,
    "status" "MessageDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "providerMessageId" TEXT,
    "errorMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationDeliveryLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NotificationChannelConfig_hospitalId_channel_key" ON "NotificationChannelConfig"("hospitalId", "channel");

-- CreateIndex
CREATE INDEX "NotificationChannelConfig_hospitalId_isEnabled_idx" ON "NotificationChannelConfig"("hospitalId", "isEnabled");

-- CreateIndex
CREATE INDEX "NotificationDeliveryLog_hospitalId_createdAt_idx" ON "NotificationDeliveryLog"("hospitalId", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationDeliveryLog_hospitalId_status_idx" ON "NotificationDeliveryLog"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "NotificationDeliveryLog_hospitalId_channel_idx" ON "NotificationDeliveryLog"("hospitalId", "channel");

-- AddForeignKey
ALTER TABLE "NotificationChannelConfig" ADD CONSTRAINT "NotificationChannelConfig_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDeliveryLog" ADD CONSTRAINT "NotificationDeliveryLog_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE CASCADE ON UPDATE CASCADE;
