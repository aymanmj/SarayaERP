-- Composite index supporting time-windowed duplicate/frequency fraud scans (Phase 30 scaling guard)
CREATE INDEX "ClaimEnvelope_policyId_icd10Code_createdAt_idx"
  ON "ClaimEnvelope" ("policyId", "icd10Code", "createdAt");
