-- WP-PKG-5: Track persistent browser/device workstationId and idle heartbeat on StaffSession
ALTER TABLE "StaffSession"
  ADD COLUMN IF NOT EXISTS "workstationId" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "staff_session_branch_active_seen_idx"
  ON "StaffSession"("activeBranchId", "revokedAt", "lastSeenAt");
