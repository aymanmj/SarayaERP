#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Saraya Vendor Control Plane — Encrypted Key Escrow & SQLite Backup
# Uses WAL-safe SQLite VACUUM INTO + SHA-256 manifest + SROBK1 (AES-256-GCM).
# CRITICAL: Losing keys/private.key prevents renewing/revoking deployed licenses.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CRYPTO_HELPER="${CONTROL_PLANE_CRYPTO_HELPER:-${SCRIPT_DIR}/offsite-backup-crypto.cjs}"
DATA_DIR="${CONTROL_PLANE_DATA_DIR:-/opt/saraya-control-plane/data}"
BACKUP_DIR="${CONTROL_PLANE_BACKUP_DIR:-/opt/saraya-control-plane/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
PASSPHRASE="${CONTROL_PLANE_BACKUP_PASSPHRASE:-${OFFSITE_BACKUP_PASSPHRASE:-}}"
RCLONE_TARGET="${CONTROL_PLANE_RCLONE_TARGET:-}"
RCLONE_CONFIG_PATH="${RCLONE_CONFIG:-}"

if [[ ! -f "${CRYPTO_HELPER}" ]]; then
  echo "ERROR: Crypto helper not found: ${CRYPTO_HELPER}" >&2
  exit 1
fi

if [[ "${#PASSPHRASE}" -lt 24 ]]; then
  echo "ERROR: CONTROL_PLANE_BACKUP_PASSPHRASE (or OFFSITE_BACKUP_PASSPHRASE) must be at least 24 characters." >&2
  exit 1
fi

DB_FILE="${DATA_DIR}/control-plane.sqlite"
PRIV_KEY="${DATA_DIR}/keys/private.key"
PUB_KEY="${DATA_DIR}/keys/public.key"

for required in "${DB_FILE}" "${PRIV_KEY}" "${PUB_KEY}"; do
  if [[ ! -f "${required}" ]]; then
    echo "ERROR: Required Control Plane file missing: ${required}" >&2
    exit 1
  fi
done

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}" 2>/dev/null || true

STAMP="$(date -u +%Y-%m-%d_%H-%M-%S)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/saraya-cp-backup.XXXXXX")"
cleanup() {
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

STAGE_DIR="${WORK_DIR}/stage"
mkdir -p "${STAGE_DIR}/keys"
chmod 700 "${STAGE_DIR}" "${STAGE_DIR}/keys" 2>/dev/null || true

# 1. Consistent WAL-safe SQLite snapshot via Node's built-in DatabaseSync VACUUM INTO
SNAPSHOT_DB="${STAGE_DIR}/control-plane.sqlite"
node -e '
  const { DatabaseSync } = require("node:sqlite");
  const src = process.argv[1];
  const dst = process.argv[2];
  const db = new DatabaseSync(src, { readOnly: true });
  const escaped = dst.replace(/'\''/g, "'\'''\''");
  db.exec(`VACUUM INTO '\''${escaped}'\''`);
  db.close();
' "${DB_FILE}" "${SNAPSHOT_DB}"

cp "${PRIV_KEY}" "${STAGE_DIR}/keys/private.key"
cp "${PUB_KEY}" "${STAGE_DIR}/keys/public.key"
chmod 600 "${STAGE_DIR}/control-plane.sqlite" "${STAGE_DIR}/keys/private.key" 2>/dev/null || true
chmod 644 "${STAGE_DIR}/keys/public.key" 2>/dev/null || true

# 2. Generate SHA-256 manifest inside the archive
(
  cd "${STAGE_DIR}"
  sha256sum control-plane.sqlite keys/private.key keys/public.key > manifest.sha256
)

RAW_TAR="${WORK_DIR}/saraya_control_plane_${STAMP}.tar.gz"
tar -czf "${RAW_TAR}" -C "${STAGE_DIR}" control-plane.sqlite keys/private.key keys/public.key manifest.sha256

# 3. Encrypt with SROBK1 (AES-256-GCM) and verify immediately
ENC_ARTIFACT="saraya_control_plane_${STAMP}.tar.gz.enc"
ENC_PATH="${BACKUP_DIR}/${ENC_ARTIFACT}"
export OFFSITE_BACKUP_PASSPHRASE="${PASSPHRASE}"

node "${CRYPTO_HELPER}" encrypt "${RAW_TAR}" "${ENC_PATH}"
node "${CRYPTO_HELPER}" verify "${ENC_PATH}"
chmod 600 "${ENC_PATH}" "${ENC_PATH}.sha256" 2>/dev/null || true

SHA_HEX="$(awk '{print $1}' "${ENC_PATH}.sha256")"
REMOTE_STATUS="skipped"

# 4. Optional immutable offsite upload via rclone (fail-closed)
if [[ -n "${RCLONE_TARGET}" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "ERROR: CONTROL_PLANE_RCLONE_TARGET is set but rclone is not installed." >&2
    exit 1
  fi
  RCLONE_ARGS=()
  if [[ -n "${RCLONE_CONFIG_PATH}" ]]; then
    RCLONE_ARGS+=(--config "${RCLONE_CONFIG_PATH}")
  fi
  DEST_BASE="${RCLONE_TARGET%/}"
  rclone "${RCLONE_ARGS[@]}" copyto "${ENC_PATH}" "${DEST_BASE}/${ENC_ARTIFACT}" || exit 1
  rclone "${RCLONE_ARGS[@]}" copyto "${ENC_PATH}.sha256" "${DEST_BASE}/${ENC_ARTIFACT}.sha256" || exit 1
  REMOTE_LIST="$(rclone "${RCLONE_ARGS[@]}" lsf "${DEST_BASE}/${ENC_ARTIFACT}")" || exit 1
  if [[ -z "${REMOTE_LIST}" ]]; then
    echo "ERROR: Remote verification returned empty for ${DEST_BASE}/${ENC_ARTIFACT}" >&2
    exit 1
  fi
  REMOTE_STATUS="ok"
fi

# 5. Prune expired local encrypted backups
if [[ "${RETENTION_DAYS}" =~ ^[0-9]+$ ]] && [[ "${RETENTION_DAYS}" -gt 0 ]]; then
  find "${BACKUP_DIR}" -maxdepth 1 -type f \
    \( -name 'saraya_control_plane_*.tar.gz.enc' -o -name 'saraya_control_plane_*.tar.gz.enc.sha256' \) \
    -mtime +"${RETENTION_DAYS}" -delete 2>/dev/null || true
fi

echo "CONTROL_PLANE_BACKUP_OK stamp=${STAMP} artifact=${ENC_ARTIFACT} sha256=${SHA_HEX} remote=${REMOTE_STATUS}"
