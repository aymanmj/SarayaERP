CREATE OR REPLACE FUNCTION guard_blood_transfusion_start_unit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    unit "BloodUnit"%ROWTYPE;
    cm "BloodCrossmatch"%ROWTYPE;
BEGIN
    IF NEW."status" = 'IN_PROGRESS'
       AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
        SELECT * INTO unit FROM "BloodUnit"
        WHERE "id" = NEW."bloodUnitId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
        IF NOT FOUND OR unit."status" <> 'ISSUED' OR unit."screeningStatus" <> 'CLEARED'
           OR unit."screeningReportReference" IS NULL
           OR unit."screeningReportReference" !~ '[^[:space:]]'
           OR unit."expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC') THEN
            RAISE EXCEPTION 'Transfusion start requires an issued, documented, unexpired blood unit';
        END IF;

        SELECT * INTO cm FROM "BloodCrossmatch"
        WHERE "id" = NEW."crossmatchId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
        IF NOT FOUND
           OR cm."crossmatchReportReference" IS NULL
           OR cm."crossmatchReportReference" !~ '[^[:space:]]'
           OR cm."validUntil" <= (clock_timestamp() AT TIME ZONE 'UTC') THEN
            RAISE EXCEPTION 'Transfusion start requires an unexpired, documented crossmatch';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
