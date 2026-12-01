#!/bin/bash
# Run inside a disposable postgres:15-alpine container with network none,
# a fresh synthetic database, and tmpfs mounts at /backups and /uploads.
set -euo pipefail

scripts=/opt/saraya-erp/scripts
[[ "${POSTGRES_DB:-}" == saraya_backup_review ]]
[[ -z "$(ls -A /backups)" && -z "$(ls -A /uploads)" ]]
export POSTGRES_HOST=127.0.0.1 PGPASSWORD="$POSTGRES_PASSWORD"

if POSTGRES_HOST=127.0.0.1 PGPORT=1 bash "$scripts/backup.sh"; then
    echo 'Backup succeeded without a database connection.' >&2
    exit 1
fi
[[ -z "$(ls -A /backups)" ]]

sql() {
    psql -XAt -v ON_ERROR_STOP=1 -h "$POSTGRES_HOST" -U "$POSTGRES_USER" -d "$1" -c "$2"
}

sql "$POSTGRES_DB" 'CREATE TABLE fixture (value integer NOT NULL); INSERT INTO fixture VALUES (42);'
mkdir -p '/backups/secondary path'
printf 'synthetic attachment\n' > /uploads/proof.txt
chown -R 1000:1000 /backups /uploads
gosu 1000:1000 bash "$scripts/backup-worker.sh" &
worker=$!
trap 'kill "$worker" 2>/dev/null || true' EXIT

for ((attempt = 0; attempt < 15; attempt++)); do
    if [[ -f /backups/worker_heartbeat ]]; then break; fi
    sleep 1
done
heartbeat=/backups/worker_heartbeat
test -f "$heartbeat"

# Hold pg_dump on a real table lock while checking that the worker stays live.
sql "$POSTGRES_DB" 'BEGIN; LOCK TABLE fixture IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(12); COMMIT;' &
locker=$!
for ((attempt = 0; attempt < 20; attempt++)); do
    if [[ "$(sql "$POSTGRES_DB" "SELECT COUNT(*) FROM pg_locks WHERE relation = 'fixture'::regclass AND mode = 'AccessExclusiveLock' AND granted;")" == 1 ]]; then break; fi
    sleep 0.25
done
[[ "$(sql "$POSTGRES_DB" "SELECT COUNT(*) FROM pg_locks WHERE relation = 'fixture'::regclass AND mode = 'AccessExclusiveLock' AND granted;")" == 1 ]]
printf '%s\n' '{"primaryPath":"/backups/secondary path"}' > /backups/trigger_backup
for ((attempt = 0; attempt < 20; attempt++)); do
    if grep -q '"status": "busy"' /backups/worker_status.json; then break; fi
    sleep 0.5
done
grep -q '"status": "busy"' /backups/worker_status.json
busy_heartbeat=$(stat -c '%Y' "$heartbeat")
for ((attempt = 0; attempt < 10; attempt++)); do
    if [[ "$(stat -c '%Y' "$heartbeat")" -gt "$busy_heartbeat" ]]; then break; fi
    sleep 0.5
done
[[ "$(stat -c '%Y' "$heartbeat")" -gt "$busy_heartbeat" ]]
grep -q '"status": "busy"' /backups/worker_status.json
kill -0 "$locker"
wait "$locker"
for ((attempt = 0; attempt < 15; attempt++)); do
    if grep -q '"lastResult": "success"' /backups/worker_status.json; then break; fi
    sleep 1
done
grep '"lastResult": "success"' /backups/worker_status.json
grep '"operation":"backup"' /backups/backup_history.jsonl
grep '"status":"success"' /backups/backup_history.jsonl

set -- /backups/saraya_backup_*.sql.gz
[[ "$#" == 1 && -f "$1" ]]
archive=$1
archive_name=${archive##*/}
printf '{"filePath":"%s","filename":"%s"}\n' "$archive" "$archive_name" > /backups/trigger_verify
for ((attempt = 0; attempt < 20; attempt++)); do
    if grep -q '"lastOperation": "verify"' /backups/worker_status.json; then break; fi
    sleep 0.5
done
grep '"lastOperation": "verify"' /backups/worker_status.json
grep '"lastResult": "success"' /backups/worker_status.json
grep '"lastBackupResult": "success"' /backups/worker_status.json
grep '"status":"passed"' /backups/verify_results.json
grep '"operation":"verify"' /backups/backup_history.jsonl

kill "$worker"
wait "$worker" || true
trap - EXIT
stopped_heartbeat=$(stat -c '%Y' "$heartbeat")
sleep 6
[[ "$(stat -c '%Y' "$heartbeat")" -eq "$stopped_heartbeat" ]]
echo 'PASS: heartbeat continued while pg_dump was blocked and stopped with the worker.'

[[ "$(stat -c '%u:%g:%a' "$archive")" == 1000:1000:600 ]]
stamp=${archive#/backups/saraya_backup_}
stamp=${stamp%.sql.gz}
bash "$scripts/verify-backup.sh" "$archive"
bash "$scripts/verify-backup.sh" "/backups/secondary path/${archive##*/}"
[[ "$(tar -xzOf "/backups/saraya_uploads_$stamp.tar.gz" ./proof.txt)" == 'synthetic attachment' ]]

(
    cd /backups
    gzip </dev/null > empty.sql.gz
    sha256sum empty.sql.gz > empty.sql.gz.sha256
)
if bash "$scripts/verify-backup.sh" /backups/empty.sql.gz; then exit 1; fi

orig_db=$POSTGRES_DB
createdb -h "$POSTGRES_HOST" -U "$POSTGRES_USER" saraya_restore_review
export POSTGRES_DB=saraya_restore_review
sql "$POSTGRES_DB" 'CREATE TABLE fixture (value integer NOT NULL); INSERT INTO fixture VALUES (99);'
if gosu 1000:1000 bash "$scripts/restore.sh" /backups/empty.sql.gz; then exit 1; fi
[[ "$(sql "$POSTGRES_DB" 'SELECT value FROM fixture')" == 99 ]]
gosu 1000:1000 bash "$scripts/restore.sh" "$archive"
[[ "$(sql "$POSTGRES_DB" 'SELECT value FROM fixture')" == 42 ]]

# Verify retention pruning respects BACKUP_MIN_KEEP=3 and removes paired uploads + sha256 sidecars
export POSTGRES_DB=$orig_db
for old_stamp in 2025-01-01_00-00-00 2025-01-02_00-00-00 2025-01-03_00-00-00; do
    touch -d '2025-01-01 00:00:00' "/backups/saraya_backup_${old_stamp}.sql.gz"
    touch -d '2025-01-01 00:00:00' "/backups/saraya_backup_${old_stamp}.sql.gz.sha256"
    touch -d '2025-01-01 00:00:00' "/backups/saraya_uploads_${old_stamp}.tar.gz"
    touch -d '2025-01-01 00:00:00' "/backups/saraya_uploads_${old_stamp}.tar.gz.sha256"
done
chown 1000:1000 /backups/saraya_*_2025-01-*
sleep 2
BACKUP_RETENTION_MODE=COUNT BACKUP_MAX_COUNT=2 BACKUP_MIN_KEEP=3 \
    gosu 1000:1000 bash "$scripts/backup.sh" /backups
set -- /backups/saraya_backup_*.sql.gz
[[ "$#" == 3 ]]
[[ ! -e /backups/saraya_backup_2025-01-01_00-00-00.sql.gz ]]
[[ ! -e /backups/saraya_uploads_2025-01-01_00-00-00.tar.gz ]]
[[ ! -e /backups/saraya_uploads_2025-01-02_00-00-00.tar.gz ]]
[[ -f /backups/saraya_backup_2025-01-03_00-00-00.sql.gz ]]

# Verify 220-table enterprise-scale restore under default max_locks_per_transaction=64
# and with an active concurrent connection on the target database, plus rollback atomicity.
createdb -h "$POSTGRES_HOST" -U "$POSTGRES_USER" saraya_stress_review
export POSTGRES_DB=saraya_stress_review
psql -XAt -v ON_ERROR_STOP=1 -h "$POSTGRES_HOST" -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
CREATE TABLE parent_ref (id integer PRIMARY KEY);
INSERT INTO parent_ref VALUES (777);
DO $$
DECLARE
    i integer;
BEGIN
    FOR i IN 1..220 LOOP
        EXECUTE format(
            'CREATE TABLE child_%s (id integer PRIMARY KEY, parent_id integer REFERENCES parent_ref(id) ON UPDATE CASCADE ON DELETE SET NULL); CREATE INDEX child_%s_parent_idx ON child_%s (parent_id);',
            lpad(i::text, 3, '0'),
            lpad(i::text, 3, '0'),
            lpad(i::text, 3, '0')
        );
    END LOOP;
END $$;
SQL
mkdir -p /backups/stress_store
chown -R 1000:1000 /backups/stress_store
gosu 1000:1000 bash "$scripts/backup.sh" /backups/stress_store
set -- /backups/stress_store/saraya_backup_*.sql.gz
[[ "$#" == 1 && -f "$1" ]]
stress_archive=$1

sql "$POSTGRES_DB" 'UPDATE parent_ref SET id = 999 WHERE id = 777;'
[[ "$(sql "$POSTGRES_DB" 'SELECT id FROM parent_ref')" == 999 ]]

psql -XAt -h "$POSTGRES_HOST" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c 'SELECT pg_sleep(30);' >/dev/null 2>&1 &
live_conn=$!
for ((attempt = 0; attempt < 20; attempt++)); do
    if [[ "$(sql postgres "SELECT COUNT(*) FROM pg_stat_activity WHERE datname = 'saraya_stress_review' AND state = 'active' AND query LIKE '%pg_sleep%';")" -ge 1 ]]; then
        break
    fi
    sleep 0.25
done

gosu 1000:1000 bash "$scripts/restore.sh" "$stress_archive"
kill "$live_conn" 2>/dev/null || true
wait "$live_conn" 2>/dev/null || true

[[ "$(sql "$POSTGRES_DB" 'SELECT id FROM parent_ref')" == 777 ]]
[[ "$(sql "$POSTGRES_DB" "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'child_%'")" == 220 ]]
[[ "$(sql postgres "SELECT COUNT(*) FROM pg_database WHERE datname LIKE '%\_rst\_%' OR datname LIKE '%\_prv\_%'")" == 0 ]]

# Verify failed pg_restore inside staging DB leaves target DB and data untouched
createdb -h "$POSTGRES_HOST" -U "$POSTGRES_USER" atomicity_src
psql -XAt -v ON_ERROR_STOP=1 -h "$POSTGRES_HOST" -U "$POSTGRES_USER" -d atomicity_src <<'SQL'
CREATE FUNCTION reject_staging_restore() RETURNS boolean LANGUAGE sql AS $$
    SELECT current_database() NOT LIKE '%\_rst\_%' ESCAPE '\';
$$;
CREATE TABLE atomicity_guard (id integer CHECK (reject_staging_restore()));
INSERT INTO atomicity_guard VALUES (1);
SQL
mkdir -p /backups/fail_store
chown -R 1000:1000 /backups/fail_store
POSTGRES_DB=atomicity_src gosu 1000:1000 bash "$scripts/backup.sh" /backups/fail_store
set -- /backups/fail_store/saraya_backup_*.sql.gz
[[ "$#" == 1 && -f "$1" ]]
fail_archive=$1

if gosu 1000:1000 bash "$scripts/restore.sh" "$fail_archive"; then
    echo 'Restore unexpectedly succeeded despite CHECK failure.' >&2
    exit 1
fi
[[ "$(sql "$POSTGRES_DB" 'SELECT id FROM parent_ref')" == 777 ]]
[[ "$(sql "$POSTGRES_DB" "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'child_%'")" == 220 ]]
[[ "$(sql postgres "SELECT CASE WHEN datallowconn THEN 1 ELSE 0 END FROM pg_database WHERE datname = 'saraya_stress_review'")" == 1 ]]
[[ "$(sql postgres "SELECT COUNT(*) FROM pg_database WHERE datname LIKE '%\_rst\_%' OR datname LIKE '%\_prv\_%'")" == 0 ]]

export POSTGRES_DB=$orig_db
echo 'PASS: Failed dump and empty archive rejected, worker verify/history, retention floor, 220-table lock-safe atomic restore, and failure isolation verified.'
