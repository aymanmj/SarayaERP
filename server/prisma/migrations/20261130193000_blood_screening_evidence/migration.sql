ALTER TABLE "BloodUnit"
    ADD COLUMN "screeningReportReference" VARCHAR(100);

CREATE FUNCTION require_blood_screening_reference()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."screeningReportReference" IS NULL
       OR NEW."screeningReportReference" !~ '[^[:space:]]' THEN
        IF NEW."status" IN ('AVAILABLE', 'CROSSMATCHED', 'ISSUED')
           OR (NEW."screeningStatus" <> 'PENDING'
               AND (TG_OP = 'INSERT' OR OLD."screeningStatus" IS DISTINCT FROM NEW."screeningStatus")) THEN
            RAISE EXCEPTION 'BloodUnit requires a screening report reference before release or screening';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER blood_unit_screening_reference_guard
BEFORE INSERT OR UPDATE ON "BloodUnit"
FOR EACH ROW EXECUTE FUNCTION require_blood_screening_reference();

CREATE FUNCTION guard_blood_transfusion_start_unit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    unit "BloodUnit"%ROWTYPE;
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
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER blood_transfusion_start_unit_guard
BEFORE INSERT OR UPDATE ON "BloodTransfusion"
FOR EACH ROW EXECUTE FUNCTION guard_blood_transfusion_start_unit();
