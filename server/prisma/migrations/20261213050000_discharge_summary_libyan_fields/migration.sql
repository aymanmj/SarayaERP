-- AlterTable
ALTER TABLE "DischargeSummary"
  ADD COLUMN IF NOT EXISTS "consultantName" TEXT,
  ADD COLUMN IF NOT EXISTS "sickLeave" TEXT;
