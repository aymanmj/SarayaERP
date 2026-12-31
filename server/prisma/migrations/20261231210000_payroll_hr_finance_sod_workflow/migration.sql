-- Migration: 20261231210000_payroll_hr_finance_sod_workflow
-- Enforce strict Segregation of Duties between HR (preparation/submission)
-- and Finance (review/return/approval/disbursement/reversal).

ALTER TYPE "PayrollStatus" ADD VALUE IF NOT EXISTS 'PENDING_FINANCE_REVIEW';
ALTER TYPE "PayrollStatus" ADD VALUE IF NOT EXISTS 'RETURNED_TO_HR';

ALTER TABLE "PayrollRun"
  ADD COLUMN IF NOT EXISTS "submittedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "returnedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "returnedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "returnReason" VARCHAR(500);
