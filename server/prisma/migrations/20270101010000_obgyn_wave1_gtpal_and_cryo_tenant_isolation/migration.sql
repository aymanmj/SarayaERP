-- Migration: 20270101010000_obgyn_wave1_gtpal_and_cryo_tenant_isolation
-- OB-Wave 1: ACOG/GTPAL ObstetricHistory fields and per-hospital CryoTank code uniqueness.

ALTER TABLE "ObstetricHistory"
  ADD COLUMN IF NOT EXISTS "termDeliveries" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pretermDeliveries" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "livingChildren" INTEGER NOT NULL DEFAULT 0;

DROP INDEX IF EXISTS "CryoTank_code_key";
ALTER TABLE "CryoTank" DROP CONSTRAINT IF EXISTS "CryoTank_code_key";
CREATE UNIQUE INDEX IF NOT EXISTS "CryoTank_hospitalId_code_key" ON "CryoTank"("hospitalId", "code");
