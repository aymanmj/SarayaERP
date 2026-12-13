#!/usr/bin/env bash
# Restore PostgreSQL PGDATA from a verified PITR basebackup and WAL archive.
# Must be executed against an offline/clean target PGDATA directory before starting Postgres.
set -euo pipefail
umask 077

BASEBACKUP_PATH="${1:?Usage: $0 <basebackup_dir> [target_pgdata] [wal_archive_dir] [recovery_target_time]}"
TARGET_PGDATA="${2:-/var/lib/postgresql/data}"
WAL_ARCHIVE_DIR="${3:-/wal_archive}"
RECOVERY_TARGET_TIME="${4:-}"

if [[ ! -d "${BASEBACKUP_PATH}" ]]; then
  echo "ERROR: Basebackup directory not found: ${BASEBACKUP_PATH}" >&2
  exit 1
fi
if [[ ! -f "${BASEBACKUP_PATH}/base.tar.gz" || ! -f "${BASEBACKUP_PATH}/base.tar.gz.sha256" ]]; then
  echo "ERROR: Missing base.tar.gz or checksum in ${BASEBACKUP_PATH}" >&2
  exit 1
fi
if [[ ! -d "${WAL_ARCHIVE_DIR}" ]]; then
  echo "ERROR: WAL archive directory not found: ${WAL_ARCHIVE_DIR}" >&2
  exit 1
fi

echo "Verifying basebackup SHA-256 checksums..."
(
  cd -- "${BASEBACKUP_PATH}"
  sha256sum -c base.tar.gz.sha256
  if [[ -f pg_wal.tar.gz && -f pg_wal.tar.gz.sha256 ]]; then
    sha256sum -c pg_wal.tar.gz.sha256
  fi
)

mkdir -p -- "${TARGET_PGDATA}"
if [[ -n "$(ls -A "${TARGET_PGDATA}")" ]]; then
  echo "ERROR: Target PGDATA (${TARGET_PGDATA}) must be empty before PITR extraction." >&2
  exit 1
fi

echo "Extracting basebackup into ${TARGET_PGDATA}..."
tar -xzf "${BASEBACKUP_PATH}/base.tar.gz" -C "${TARGET_PGDATA}"
if [[ -f "${BASEBACKUP_PATH}/pg_wal.tar.gz" ]]; then
  mkdir -p -- "${TARGET_PGDATA}/pg_wal"
  tar -xzf "${BASEBACKUP_PATH}/pg_wal.tar.gz" -C "${TARGET_PGDATA}/pg_wal"
fi

chmod 700 "${TARGET_PGDATA}"
touch "${TARGET_PGDATA}/recovery.signal"

{
  echo "restore_command = 'cp ${WAL_ARCHIVE_DIR}/%f %p'"
  if [[ -n "${RECOVERY_TARGET_TIME}" ]]; then
    escaped_time="${RECOVERY_TARGET_TIME//\'/\'\'}"
    echo "recovery_target_time = '${escaped_time}'"
  fi
  echo "recovery_target_action = 'promote'"
} >> "${TARGET_PGDATA}/postgresql.auto.conf"

if id postgres >/dev/null 2>&1; then
  chown -R postgres:postgres "${TARGET_PGDATA}"
fi

echo "PITR_PGDATA_PREPARED=${TARGET_PGDATA} wal_archive=${WAL_ARCHIVE_DIR}"
