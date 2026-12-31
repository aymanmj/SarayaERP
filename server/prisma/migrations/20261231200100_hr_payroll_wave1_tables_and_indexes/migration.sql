-- HR-Wave 1 (Part 2/2): Libyan Post-2025 Statutory Payroll Policy (0% Jihad Tax),
-- Cost-Center GL Allocation, Night Shift / On-Call Allowances,
-- Payroll Disbursement (PAID), Reversal (REVERSED), and Partial Active Uniqueness.

-- 1. Create PayrollStatutoryPolicy table (NO Jihad Tax — abolished Feb/Jul 2025)
CREATE TABLE IF NOT EXISTS "PayrollStatutoryPolicy" (
    "id" SERIAL NOT NULL,
    "hospitalId" INTEGER NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "employeeSocialSecurityRate" DECIMAL(19,6) NOT NULL DEFAULT 0.037500,
    "employerSocialSecurityRate" DECIMAL(19,6) NOT NULL DEFAULT 0.105000,
    "solidarityEnabled" BOOLEAN NOT NULL DEFAULT true,
    "solidarityRate" DECIMAL(19,6) NOT NULL DEFAULT 0.010000,
    "taxEnabled" BOOLEAN NOT NULL DEFAULT true,
    "singleMonthlyExemption" DECIMAL(18,3) NOT NULL DEFAULT 150.000,
    "marriedMonthlyExemption" DECIMAL(18,3) NOT NULL DEFAULT 200.000,
    "childMonthlyExemption" DECIMAL(18,3) NOT NULL DEFAULT 25.000,
    "firstBracketLimit" DECIMAL(18,3) NOT NULL DEFAULT 1000.000,
    "firstBracketRate" DECIMAL(19,6) NOT NULL DEFAULT 0.050000,
    "excessBracketRate" DECIMAL(19,6) NOT NULL DEFAULT 0.100000,
    "enforceFourEyesApproval" BOOLEAN NOT NULL DEFAULT true,
    "createdById" INTEGER,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollStatutoryPolicy_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PayrollStatutoryPolicy_hospitalId_isActive_effectiveFrom_idx"
    ON "PayrollStatutoryPolicy"("hospitalId", "isActive", "effectiveFrom");

ALTER TABLE "PayrollStatutoryPolicy"
    ADD CONSTRAINT "PayrollStatutoryPolicy_hospitalId_fkey"
    FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. Extend PayrollRun lifecycle, statutory totals, disbursement & reversal
ALTER TABLE "PayrollRun"
    ADD COLUMN IF NOT EXISTS "runType" VARCHAR(24) NOT NULL DEFAULT 'REGULAR',
    ADD COLUMN IF NOT EXISTS "totalEmployerSocialSecurity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "totalEmployeeSocialSecurity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "totalSolidarity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "totalTax" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "paidById" INTEGER,
    ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "paymentMethod" VARCHAR(24),
    ADD COLUMN IF NOT EXISTS "bankDisbursedAmount" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "cashDisbursedAmount" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "paymentReference" VARCHAR(120),
    ADD COLUMN IF NOT EXISTS "disbursementEntryId" INTEGER,
    ADD COLUMN IF NOT EXISTS "reversedById" INTEGER,
    ADD COLUMN IF NOT EXISTS "reversedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "reversalReason" VARCHAR(500),
    ADD COLUMN IF NOT EXISTS "reversalEntryId" INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRun_disbursementEntryId_key" ON "PayrollRun"("disbursementEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRun_reversalEntryId_key" ON "PayrollRun"("reversalEntryId");

ALTER TABLE "PayrollRun"
    ADD CONSTRAINT "PayrollRun_disbursementEntryId_fkey"
    FOREIGN KEY ("disbursementEntryId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PayrollRun"
    ADD CONSTRAINT "PayrollRun_reversalEntryId_fkey"
    FOREIGN KEY ("reversalEntryId") REFERENCES "AccountingEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Replace strict unique index with partial unique index so reversed/cancelled runs can be re-issued
DROP INDEX IF EXISTS "PayrollRun_hospitalId_month_year_key";
CREATE INDEX IF NOT EXISTS "PayrollRun_hospitalId_month_year_idx" ON "PayrollRun"("hospitalId", "month", "year");
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRun_hospitalId_month_year_active_key"
    ON "PayrollRun"("hospitalId", "month", "year")
    WHERE "status" NOT IN ('CANCELLED', 'REVERSED') AND "runType" = 'REGULAR';

-- 3. Extend PayrollSlip with night shift, on-call, proration, cost center, and statutory breakdown
ALTER TABLE "PayrollSlip"
    ADD COLUMN IF NOT EXISTS "nightShiftAllowance" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "onCallAllowance" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "nightShiftsCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "onCallDaysCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "prorationFactor" DECIMAL(10,6) NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS "employeeSocialSecurity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "employerSocialSecurity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "solidarityDeduction" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "familyExemptionAmount" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "taxableIncome" DECIMAL(18,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "costCenterId" INTEGER,
    ADD COLUMN IF NOT EXISTS "statutoryBreakdownJson" JSONB;

CREATE INDEX IF NOT EXISTS "PayrollSlip_payrollRunId_costCenterId_idx" ON "PayrollSlip"("payrollRunId", "costCenterId");
