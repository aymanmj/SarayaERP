-- Migration: 20261231230000_rbac2_and_payroll_regulatory_holds
-- HR-Wave 3: Payroll policy snapshots, unresolved absence gate,
-- medical credential regulatory holds (isHold/releaseHold), and CLOSED state.

ALTER TYPE "PayrollStatus" ADD VALUE IF NOT EXISTS 'CLOSED';

ALTER TABLE "PayrollStatutoryPolicy"
  ADD COLUMN IF NOT EXISTS "enforceRegulatoryHolds" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "enforceUnresolvedAbsenceGate" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "PayrollRun"
  ADD COLUMN IF NOT EXISTS "policySnapshotJson" JSONB,
  ADD COLUMN IF NOT EXISTS "closedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3);

ALTER TABLE "PayrollSlip"
  ADD COLUMN IF NOT EXISTS "isHold" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "holdReason" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "holdReleasedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "holdReleasedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "isPaid" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "holdReleaseEntryId" INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS "PayrollSlip_holdReleaseEntryId_key" ON "PayrollSlip"("holdReleaseEntryId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PayrollSlip_holdReleaseEntryId_fkey') THEN
    ALTER TABLE "PayrollSlip"
      ADD CONSTRAINT "PayrollSlip_holdReleaseEntryId_fkey"
      FOREIGN KEY ("holdReleaseEntryId") REFERENCES "AccountingEntry"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Fix guard_staff_credential() to support employee-only StaffCredential records
-- (migration 20261128003000 made userId nullable and added employeeId without updating the trigger).
CREATE OR REPLACE FUNCTION guard_staff_credential()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Staff credentialing records are compliance evidence and cannot be deleted'
            USING ERRCODE = '23514';
    END IF;

    IF NEW."userId" IS NULL AND NEW."employeeId" IS NULL THEN
        RAISE EXCEPTION 'Staff credential must belong to either a user or an employee'
            USING ERRCODE = '23514';
    END IF;

    IF NEW."userId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "User" u
        WHERE u."id" = NEW."userId"
          AND (
              u."hospitalId" = NEW."hospitalId"
              OR EXISTS (
                  SELECT 1 FROM "UserHospitalAccess" uha
                  WHERE uha."userId" = u."id"
                    AND uha."hospitalId" = NEW."hospitalId"
              )
          )
    ) THEN
        RAISE EXCEPTION 'Staff member does not belong to or have active access to this hospital'
            USING ERRCODE = '23514';
    END IF;

    IF NEW."employeeId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "Employee" e
        WHERE e."id" = NEW."employeeId"
          AND e."hospitalId" = NEW."hospitalId"
    ) THEN
        RAISE EXCEPTION 'Employee does not belong to this hospital'
            USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD."status" = 'REVOKED' THEN
            RAISE EXCEPTION 'Revoked staff credential is permanently closed and cannot be modified'
                USING ERRCODE = '23514';
        END IF;

        IF NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId"
           OR NEW."userId" IS DISTINCT FROM OLD."userId"
           OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
           OR NEW."credentialType" IS DISTINCT FROM OLD."credentialType" THEN
            RAISE EXCEPTION 'Staff credential ownership and type cannot be altered'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END $$;
