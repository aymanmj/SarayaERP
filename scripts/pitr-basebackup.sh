#!/usr/bin/env bash
# Create a verified PostgreSQL physical base backup for PITR (RPO <= 5 minutes).
set -euo pipefail
umask 077

PG_HOST="${POSTGRES_HOST:-postgres}"
PG_PORT="${POSTGRES_PORT:-5432}"
PG_USER="${POSTGRES_USER:-admin}"
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"

BASEBACKUP_ROOT="${BASEBACKUP_DIR:-/backups/basebackups}"
STAMP="$(date +%Y-%m-%d_%H-%M-%S)"
TARGET_DIR="${BASEBACKUP_ROOT}/${STAMP}"

mkdir -p -- "${BASEBACKUP_ROOT}"
BASEBACKUP_ROOT="$(cd -- "${BASEBACKUP_ROOT}" && pwd -P)"
TARGET_DIR="${BASEBACKUP_ROOT}/${STAMP}"

if [[ -e "${TARGET_DIR}" ]]; then
  echo "Refusing to overwrite existing basebackup directory: ${TARGET_DIR}" >&2
  exit 1
fi

STAGING="$(mktemp -d "${BASEBACKUP_ROOT}/.pitr-basebackup.XXXXXXXX")"
cleanup() {
  rm -rf -- "${STAGING}"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

echo "Starting pg_basebackup from ${PG_HOST}:${PG_PORT} -> ${TARGET_DIR}"
pg_basebackup \
  -h "${PG_HOST}" \
  -p "${PG_PORT}" \
  -U "${PG_USER}" \
  -D "${STAGING}/data" \
  -Ft \
  -z \
  -X fetch \
  --checkpoint=fast

if [[ ! -f "${STAGING}/data/base.tar.gz" ]]; then
  echo "ERROR: Missing base.tar.gz in pg_basebackup output" >&2
  exit 1
fi

(
  cd -- "${STAGING}/data"
  sha256sum base.tar.gz > base.tar.gz.sha256
  if [[ -f pg_wal.tar.gz ]]; then
    sha256sum pg_wal.tar.gz > pg_wal.tar.gz.sha256
  fi
  cat > metadata.json <<EOF
{
  "stamp": "${STAMP}",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "pgHost": "${PG_HOST}",
  "pgUser": "${PG_USER}",
  "format": "tar-gzip-wal-fetch"
}
EOF
)

mv -- "${STAGING}/data" "${TARGET_DIR}"
echo "PITR_BASEBACKUP_PUBLISHED=${TARGET_DIR}"
