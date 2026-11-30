ALTER TABLE "BloodCrossmatch"
    ADD COLUMN "crossmatchReportReference" VARCHAR(100),
    ALTER COLUMN "antibodyScreen" DROP DEFAULT,
    ALTER COLUMN "crossmatchResult" DROP DEFAULT;

ALTER TABLE "BloodCrossmatch"
    ADD CONSTRAINT "BloodCrossmatch_active_report_chk" CHECK (
        "status" NOT IN ('ACTIVE', 'ISSUED')
        OR ("crossmatchReportReference" IS NOT NULL
            AND "crossmatchReportReference" ~ '[^[:space:]]')
    ) NOT VALID;
