-- Persist ZKTeco ADMS AttLog and OpLog stamps across container restarts
ALTER TABLE "BiometricDevice"
  ADD COLUMN IF NOT EXISTS "lastAttStamp" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "lastOpStamp" VARCHAR(64);
