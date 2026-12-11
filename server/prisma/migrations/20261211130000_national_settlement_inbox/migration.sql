BEGIN;
CREATE TABLE "NationalSettlementReceipt" (
    "batchId" INTEGER PRIMARY KEY REFERENCES "ClaimBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deliveryId" TEXT NOT NULL UNIQUE,
    "disbursementNumber" TEXT NOT NULL UNIQUE,
    "bankReference" TEXT NOT NULL,
    "paymentChannel" TEXT NOT NULL,
    "valueDate" TIMESTAMP(3) NOT NULL,
    "grossAmount" DECIMAL(18,3) NOT NULL CHECK ("grossAmount" > 0),
    "feeAmount" DECIMAL(18,3) NOT NULL CHECK ("feeAmount" >= 0),
    "netAmount" DECIMAL(18,3) NOT NULL CHECK ("netAmount" = GREATEST(0, "grossAmount" - "feeAmount")),
    "status" TEXT NOT NULL DEFAULT 'PENDING_ERA' CHECK ("status" IN ('PENDING_ERA','LINKED','DISCREPANCY')),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "NationalSettlementReceipt_status_receivedAt_idx"
ON "NationalSettlementReceipt"("status", "receivedAt");
COMMIT;
