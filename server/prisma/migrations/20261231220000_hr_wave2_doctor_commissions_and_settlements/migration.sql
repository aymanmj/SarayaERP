-- Migration: 20261231220000_hr_wave2_doctor_commissions_and_settlements
-- HR-Wave 2: 3-mode doctor commission basis (BILLED_ISSUED, COLLECTED_CASH_ONLY, COLLECTED_TOTAL)
-- and visiting/contracting doctor settlement lifecycle.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CommissionBasisMode') THEN
    CREATE TYPE "CommissionBasisMode" AS ENUM ('BILLED_ISSUED', 'COLLECTED_CASH_ONLY', 'COLLECTED_TOTAL');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DoctorSettlementStatus') THEN
    CREATE TYPE "DoctorSettlementStatus" AS ENUM ('DRAFT', 'PENDING_FINANCE_REVIEW', 'APPROVED', 'PAID', 'REVERSED');
  END IF;
END $$;

ALTER TABLE "PayrollStatutoryPolicy"
  ADD COLUMN IF NOT EXISTS "commissionBasisMode" "CommissionBasisMode" NOT NULL DEFAULT 'BILLED_ISSUED';

CREATE TABLE IF NOT EXISTS "DoctorSettlement" (
  "id" SERIAL NOT NULL,
  "hospitalId" INTEGER NOT NULL,
  "settlementNo" VARCHAR(64) NOT NULL,
  "doctorId" INTEGER NOT NULL,
  "employeeId" INTEGER,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "basisMode" "CommissionBasisMode" NOT NULL DEFAULT 'BILLED_ISSUED',
  "status" "DoctorSettlementStatus" NOT NULL DEFAULT 'DRAFT',
  "grossBilled" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "refundsAndAdjustments" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "eligibleRevenue" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "totalCommission" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "withholdingTax" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "netPayable" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "paymentMethod" VARCHAR(24),
  "paymentReference" VARCHAR(120),
  "notes" VARCHAR(500),
  "createdById" INTEGER,
  "submittedById" INTEGER,
  "submittedAt" TIMESTAMP(3),
  "approvedById" INTEGER,
  "approvedAt" TIMESTAMP(3),
  "paidById" INTEGER,
  "paidAt" TIMESTAMP(3),
  "reversedById" INTEGER,
  "reversedAt" TIMESTAMP(3),
  "reversalReason" VARCHAR(500),
  "accountingEntryId" INTEGER,
  "disbursementEntryId" INTEGER,
  "reversalEntryId" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DoctorSettlement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DoctorSettlementLine" (
  "id" SERIAL NOT NULL,
  "settlementId" INTEGER NOT NULL,
  "sourceKind" VARCHAR(24) NOT NULL,
  "chargeId" INTEGER,
  "surgeryTeamId" INTEGER,
  "invoiceId" INTEGER,
  "serviceType" "ServiceType",
  "description" VARCHAR(255) NOT NULL,
  "grossAmount" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "eligibleAmount" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  "commissionRate" DECIMAL(19, 6) NOT NULL DEFAULT 0,
  "commissionAmount" DECIMAL(18, 3) NOT NULL DEFAULT 0,
  CONSTRAINT "DoctorSettlementLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DoctorSettlement_accountingEntryId_key" ON "DoctorSettlement"("accountingEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "DoctorSettlement_disbursementEntryId_key" ON "DoctorSettlement"("disbursementEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "DoctorSettlement_reversalEntryId_key" ON "DoctorSettlement"("reversalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "DoctorSettlement_hospitalId_settlementNo_key" ON "DoctorSettlement"("hospitalId", "settlementNo");
CREATE INDEX IF NOT EXISTS "DoctorSettlement_hospitalId_doctorId_status_idx" ON "DoctorSettlement"("hospitalId", "doctorId", "status");

CREATE INDEX IF NOT EXISTS "DoctorSettlementLine_settlementId_idx" ON "DoctorSettlementLine"("settlementId");
CREATE INDEX IF NOT EXISTS "DoctorSettlementLine_chargeId_idx" ON "DoctorSettlementLine"("chargeId");
CREATE INDEX IF NOT EXISTS "DoctorSettlementLine_surgeryTeamId_idx" ON "DoctorSettlementLine"("surgeryTeamId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_hospitalId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_doctorId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_employeeId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_accountingEntryId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_accountingEntryId_fkey" FOREIGN KEY ("accountingEntryId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_disbursementEntryId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_disbursementEntryId_fkey" FOREIGN KEY ("disbursementEntryId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlement_reversalEntryId_fkey') THEN
    ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_reversalEntryId_fkey" FOREIGN KEY ("reversalEntryId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoctorSettlementLine_settlementId_fkey') THEN
    ALTER TABLE "DoctorSettlementLine" ADD CONSTRAINT "DoctorSettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "DoctorSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
