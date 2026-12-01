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
    if [[ -f /backups/worker_status.json ]]; then break; fi
    sleep 1
done
test -f /backups/worker_status.json
printf '%s\n' '{"primaryPath":"/backups/secondary path"}' > /backups/trigger_backup
for ((attempt = 0; attempt < 15; attempt++)); do
    if grep -q '"lastResult": "success"' /backups/worker_status.json; then break; fi
    sleep 1
done
grep '"lastResult": "success"' /backups/worker_status.json

set -- /backups/saraya_backup_*.sql.gz
[[ "$#" == 1 && -f "$1" ]]
archive=$1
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

createdb -h "$POSTGRES_HOST" -U "$POSTGRES_USER" saraya_restore_review
export POSTGRES_DB=saraya_restore_review
sql "$POSTGRES_DB" 'CREATE TABLE fixture (value integer NOT NULL); INSERT INTO fixture VALUES (99);'
if gosu 1000:1000 bash "$scripts/restore.sh" /backups/empty.sql.gz; then exit 1; fi
[[ "$(sql "$POSTGRES_DB" 'SELECT value FROM fixture')" == 99 ]]
gosu 1000:1000 bash "$scripts/restore.sh" "$archive"
[[ "$(sql "$POSTGRES_DB" 'SELECT value FROM fixture')" == 42 ]]
echo 'PASS: Failed dump and empty archive rejected, worker backup and database restore verified.'
