ALTER TABLE "Waitlist"
    ADD COLUMN "followUpBookingId" INTEGER,
    ADD COLUMN "notificationChannel" VARCHAR(16),
    ADD COLUMN "notificationReference" VARCHAR(160),
    ADD COLUMN "notifiedAt" TIMESTAMP(3);

-- Earlier releases marked candidates notified without recording any contact.
UPDATE "Waitlist" SET "status" = 'FOLLOW_UP_REQUIRED' WHERE "status" = 'NOTIFIED';

CREATE UNIQUE INDEX "Waitlist_followUpBookingId_key" ON "Waitlist"("followUpBookingId");
ALTER TABLE "Waitlist"
    ADD CONSTRAINT "Waitlist_followUpBookingId_fkey"
        FOREIGN KEY ("followUpBookingId") REFERENCES "ResourceBooking"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "Waitlist_notification_evidence_chk" CHECK (
        "status" <> 'NOTIFIED' OR (
            "notifiedAt" IS NOT NULL AND "notificationChannel" IS NOT NULL
            AND "notificationChannel" IN ('PHONE', 'SMS', 'EMAIL', 'IN_PERSON')
            AND "notificationReference" IS NOT NULL
            AND "notificationReference" ~ '[^[:space:]]'
        )
    );

CREATE FUNCTION guard_waitlist_hospital_references()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "Patient" WHERE "id" = NEW."patientId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Waitlist patient must belong to the waitlist hospital';
    END IF;
    IF NEW."resourceId" IS NOT NULL THEN
        PERFORM 1 FROM "Resource" WHERE "id" = NEW."resourceId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Waitlist resource must belong to the waitlist hospital';
        END IF;
    END IF;
    IF NEW."departmentId" IS NOT NULL THEN
        PERFORM 1 FROM "Department" WHERE "id" = NEW."departmentId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Waitlist department must belong to the waitlist hospital';
        END IF;
    END IF;
    IF NEW."doctorId" IS NOT NULL THEN
        PERFORM 1 FROM "User" WHERE "id" = NEW."doctorId" AND "hospitalId" = NEW."hospitalId" FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Waitlist doctor must belong to the waitlist hospital';
        END IF;
    END IF;
    IF NEW."followUpBookingId" IS NOT NULL THEN
        PERFORM 1
        FROM "ResourceBooking" b JOIN "Resource" r ON r."id" = b."resourceId"
        WHERE b."id" = NEW."followUpBookingId" AND r."hospitalId" = NEW."hospitalId"
        FOR SHARE OF b, r;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Waitlist follow-up booking must belong to the waitlist hospital';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER waitlist_hospital_references_guard
BEFORE INSERT OR UPDATE OF "hospitalId", "patientId", "resourceId", "departmentId", "doctorId", "followUpBookingId"
ON "Waitlist" FOR EACH ROW EXECUTE FUNCTION guard_waitlist_hospital_references();
