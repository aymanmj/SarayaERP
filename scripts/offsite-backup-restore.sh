#!/usr/bin/env bash
set -euo pipefail
umask 077

# Download, verify, decrypt, and validate an encrypted Saraya offsite backup set.
# Supported transports: rclone | s3 | ssh | local

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
OFFSITE_TRANSPORT="${OFFSITE_TRANSPORT:?Set OFFSITE_TRANSPORT to rclone, s3, ssh, or local}"
BACKUP_STAMP="${BACKUP_STAMP:?Set BACKUP_STAMP (e.g. 2026-12-06_02-00-00)}"
RESTORE_OUTPUT_DIR="${RESTORE_OUTPUT_DIR:?Set RESTORE_OUTPUT_DIR to the clean target restore directory}"
: "${OFFSITE_BACKUP_PASSPHRASE:?OFFSITE_BACKUP_PASSPHRASE is required (>= 24 characters)}"
CRYPTO_CLI="${OFFSITE_CRYPTO_CLI:-$SCRIPT_DIR/offsite-backup-crypto.cjs}"

if [[ ! -f "$CRYPTO_CLI" ]]; then
  echo "Crypto CLI not found: $CRYPTO_CLI" >&2
  exit 1
fi

mkdir -p -- "$RESTORE_OUTPUT_DIR"
chmod 700 -- "$RESTORE_OUTPUT_DIR"
RESTORE_OUTPUT_DIR="$(cd -- "$RESTORE_OUTPUT_DIR" && pwd -P)"

ENC_NAME="saraya_offsite_${BACKUP_STAMP}.tar.enc"
ENC_SHA_NAME="${ENC_NAME}.sha256"

STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/.saraya-offsite-restore.XXXXXXXX")"
cleanup() {
  rm -rf -- "$STAGING_DIR"
}
trap cleanup EXIT

ENC_PATH="$STAGING_DIR/$ENC_NAME"
ENC_SHA_PATH="$STAGING_DIR/$ENC_SHA_NAME"
BUNDLE_PATH="$STAGING_DIR/saraya_offsite_${BACKUP_STAMP}.tar"

download_offsite() {
  case "$OFFSITE_TRANSPORT" in
    rclone)
      : "${OFFSITE_RCLONE_REMOTE:?OFFSITE_RCLONE_REMOTE is required}"
      local target="${OFFSITE_RCLONE_REMOTE%/}"
      rclone copyto "$target/$ENC_NAME" "$ENC_PATH"
      rclone copyto "$target/$ENC_SHA_NAME" "$ENC_SHA_PATH"
      ;;
    s3)
      : "${OFFSITE_S3_URI:?OFFSITE_S3_URI is required}"
      local target="${OFFSITE_S3_URI%/}"
      local endpoint_args=()
      if [[ -n "${OFFSITE_S3_ENDPOINT:-}" ]]; then
        endpoint_args=(--endpoint-url "$OFFSITE_S3_ENDPOINT")
      fi
      aws "${endpoint_args[@]}" s3 cp "$target/$ENC_NAME" "$ENC_PATH"
      aws "${endpoint_args[@]}" s3 cp "$target/$ENC_SHA_NAME" "$ENC_SHA_PATH"
      ;;
    ssh)
      : "${OFFSITE_SSH_TARGET:?OFFSITE_SSH_TARGET is required}"
      local scp_opts=(-B)
      if [[ -n "${OFFSITE_SSH_PORT:-}" ]]; then
        scp_opts+=(-P "$OFFSITE_SSH_PORT")
      fi
      if [[ -n "${OFFSITE_SSH_KEY:-}" ]]; then
        scp_opts+=(-i "$OFFSITE_SSH_KEY")
      fi
      scp "${scp_opts[@]}" "$OFFSITE_SSH_TARGET/$ENC_NAME" "$ENC_PATH"
      scp "${scp_opts[@]}" "$OFFSITE_SSH_TARGET/$ENC_SHA_NAME" "$ENC_SHA_PATH"
      ;;
    local)
      : "${OFFSITE_LOCAL_DIR:?OFFSITE_LOCAL_DIR is required}"
      cp -- "$OFFSITE_LOCAL_DIR/$ENC_NAME" "$ENC_PATH"
      cp -- "$OFFSITE_LOCAL_DIR/$ENC_SHA_NAME" "$ENC_SHA_PATH"
      ;;
    *)
      echo "Unsupported OFFSITE_TRANSPORT: $OFFSITE_TRANSPORT" >&2
      exit 1
      ;;
  esac
}

download_offsite

(
  cd -- "$STAGING_DIR"
  sha256sum -c "$ENC_SHA_NAME"
)

node "$CRYPTO_CLI" decrypt "$ENC_PATH" "$BUNDLE_PATH"
(
  cd -- "$RESTORE_OUTPUT_DIR"
  tar -xf "$BUNDLE_PATH"
)

DB_FILE="saraya_backup_${BACKUP_STAMP}.sql.gz"
DB_SHA_FILE="${DB_FILE}.sha256"
UPLOADS_FILE="saraya_uploads_${BACKUP_STAMP}.tar.gz"
UPLOADS_SHA_FILE="${UPLOADS_FILE}.sha256"

(
  cd -- "$RESTORE_OUTPUT_DIR"
  sha256sum -c "$DB_SHA_FILE"
  if command -v pg_restore >/dev/null 2>&1; then
    gzip -dc -- "$DB_FILE" | pg_restore --file=/dev/null
  else
    gzip -t -- "$DB_FILE"
  fi
  if [[ -f "$UPLOADS_FILE" ]]; then
    sha256sum -c "$UPLOADS_SHA_FILE"
    tar -tzf "$UPLOADS_FILE" > /dev/null
  fi
)

echo "OFFSITE_RESTORE_VERIFIED stamp=$BACKUP_STAMP dir=$RESTORE_OUTPUT_DIR"
