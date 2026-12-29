#!/usr/bin/env bash
set -euo pipefail
umask 077

# Encrypt and upload the latest verified Saraya backup set to offsite storage.
# Supported remote transports: rclone | s3 | ssh | local
# Optional dual-target local mirror (e.g. hospital NAS / external disk): LOCAL_MIRROR_DIR

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
BACKUP_DIR="${BACKUP_DIR:-/opt/saraya-demo/backups}"
OFFSITE_TRANSPORT="${OFFSITE_TRANSPORT:?Set OFFSITE_TRANSPORT to rclone, s3, ssh, or local}"
LOCAL_MIRROR_DIR="${LOCAL_MIRROR_DIR:-}"
: "${OFFSITE_BACKUP_PASSPHRASE:?OFFSITE_BACKUP_PASSPHRASE is required (>= 24 characters)}"
CRYPTO_CLI="${OFFSITE_CRYPTO_CLI:-$SCRIPT_DIR/offsite-backup-crypto.cjs}"

if [[ ! -d "$BACKUP_DIR" ]]; then
  echo "Backup directory not found: $BACKUP_DIR" >&2
  exit 1
fi
if [[ ! -f "$CRYPTO_CLI" ]]; then
  echo "Crypto CLI not found: $CRYPTO_CLI" >&2
  exit 1
fi

BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd -P)"

resolve_latest_stamp() {
  if [[ -n "${BACKUP_STAMP:-}" ]]; then
    printf '%s' "$BACKUP_STAMP"
    return 0
  fi
  local latest_file
  latest_file=$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'saraya_backup_*.sql.gz' -printf '%f\n' | sort | tail -n 1 || true)
  if [[ -z "$latest_file" ]]; then
    echo "No saraya_backup_*.sql.gz archives found in $BACKUP_DIR" >&2
    exit 1
  fi
  local stamp="${latest_file#saraya_backup_}"
  stamp="${stamp%.sql.gz}"
  printf '%s' "$stamp"
}

STAMP="$(resolve_latest_stamp)"
DB_FILE="saraya_backup_${STAMP}.sql.gz"
DB_SHA_FILE="${DB_FILE}.sha256"
UPLOADS_FILE="saraya_uploads_${STAMP}.tar.gz"
UPLOADS_SHA_FILE="${UPLOADS_FILE}.sha256"

if [[ ! -f "$BACKUP_DIR/$DB_FILE" || ! -f "$BACKUP_DIR/$DB_SHA_FILE" ]]; then
  echo "Missing database backup or checksum for stamp '$STAMP' in $BACKUP_DIR" >&2
  exit 1
fi

(
  cd -- "$BACKUP_DIR"
  sha256sum -c "$DB_SHA_FILE"
)

BUNDLE_MEMBERS=("$DB_FILE" "$DB_SHA_FILE")
INCLUDES_UPLOADS="false"
if [[ -f "$BACKUP_DIR/$UPLOADS_FILE" ]]; then
  if [[ ! -f "$BACKUP_DIR/$UPLOADS_SHA_FILE" ]]; then
    echo "Missing uploads checksum file: $UPLOADS_SHA_FILE" >&2
    exit 1
  fi
  (
    cd -- "$BACKUP_DIR"
    sha256sum -c "$UPLOADS_SHA_FILE"
  )
  BUNDLE_MEMBERS+=("$UPLOADS_FILE" "$UPLOADS_SHA_FILE")
  INCLUDES_UPLOADS="true"
fi

STAGING_DIR="$(mktemp -d "${TMPDIR:-/tmp}/.saraya-offsite-sync.XXXXXXXX")"
cleanup() {
  rm -rf -- "$STAGING_DIR"
}
trap cleanup EXIT

BUNDLE_NAME="saraya_offsite_${STAMP}.tar"
ENC_NAME="${BUNDLE_NAME}.enc"
ENC_SHA_NAME="${ENC_NAME}.sha256"
BUNDLE_PATH="$STAGING_DIR/$BUNDLE_NAME"
ENC_PATH="$STAGING_DIR/$ENC_NAME"
ENC_SHA_PATH="$STAGING_DIR/$ENC_SHA_NAME"

(
  cd -- "$BACKUP_DIR"
  tar -cf "$BUNDLE_PATH" "${BUNDLE_MEMBERS[@]}"
)
node "$CRYPTO_CLI" encrypt "$BUNDLE_PATH" "$ENC_PATH"
node "$CRYPTO_CLI" verify "$ENC_PATH"

SHA256_HEX="$(awk 'NR==1{print $1}' "$ENC_SHA_PATH")"

upload_offsite() {
  case "$OFFSITE_TRANSPORT" in
    rclone)
      : "${OFFSITE_RCLONE_REMOTE:?OFFSITE_RCLONE_REMOTE is required (e.g. r2:saraya-backups)}"
      local target="${OFFSITE_RCLONE_REMOTE%/}"
      rclone copyto "$ENC_PATH" "$target/$ENC_NAME" || return 1
      rclone copyto "$ENC_SHA_PATH" "$target/$ENC_SHA_NAME" || return 1
      [[ -n "$(rclone lsf "$target/$ENC_NAME")" ]] || return 1
      [[ -n "$(rclone lsf "$target/$ENC_SHA_NAME")" ]] || return 1
      ;;
    s3)
      : "${OFFSITE_S3_URI:?OFFSITE_S3_URI is required (e.g. s3://saraya-backups/demo)}"
      local target="${OFFSITE_S3_URI%/}"
      local endpoint_args=()
      if [[ -n "${OFFSITE_S3_ENDPOINT:-}" ]]; then
        endpoint_args=(--endpoint-url "$OFFSITE_S3_ENDPOINT")
      fi
      aws "${endpoint_args[@]}" s3 cp "$ENC_PATH" "$target/$ENC_NAME" || return 1
      aws "${endpoint_args[@]}" s3 cp "$ENC_SHA_PATH" "$target/$ENC_SHA_NAME" || return 1
      [[ -n "$(aws "${endpoint_args[@]}" s3 ls "$target/$ENC_NAME")" ]] || return 1
      [[ -n "$(aws "${endpoint_args[@]}" s3 ls "$target/$ENC_SHA_NAME")" ]] || return 1
      ;;
    ssh)
      : "${OFFSITE_SSH_TARGET:?OFFSITE_SSH_TARGET is required (e.g. backup@offsite:/srv/saraya-backups)}"
      local remote_host="${OFFSITE_SSH_TARGET%%:*}"
      local remote_dir="${OFFSITE_SSH_TARGET#*:}"
      local ssh_opts=()
      local scp_opts=(-B)
      if [[ -n "${OFFSITE_SSH_PORT:-}" ]]; then
        ssh_opts+=(-p "$OFFSITE_SSH_PORT")
        scp_opts+=(-P "$OFFSITE_SSH_PORT")
      fi
      if [[ -n "${OFFSITE_SSH_KEY:-}" ]]; then
        ssh_opts+=(-i "$OFFSITE_SSH_KEY")
        scp_opts+=(-i "$OFFSITE_SSH_KEY")
      fi
      ssh "${ssh_opts[@]}" "$remote_host" "mkdir -p '$remote_dir' && chmod 700 '$remote_dir'" || return 1
      scp "${scp_opts[@]}" "$ENC_PATH" "$ENC_SHA_PATH" "$OFFSITE_SSH_TARGET/" || return 1
      ssh "${ssh_opts[@]}" "$remote_host" "cd '$remote_dir' && sha256sum -c '$ENC_SHA_NAME'" || return 1
      ;;
    local)
      : "${OFFSITE_LOCAL_DIR:?OFFSITE_LOCAL_DIR is required for OFFSITE_TRANSPORT=local}"
      mkdir -p -- "$OFFSITE_LOCAL_DIR" || return 1
      chmod 700 -- "$OFFSITE_LOCAL_DIR" || return 1
      cp -- "$ENC_PATH" "$OFFSITE_LOCAL_DIR/$ENC_NAME" || return 1
      cp -- "$ENC_SHA_PATH" "$OFFSITE_LOCAL_DIR/$ENC_SHA_NAME" || return 1
      chmod 600 -- "$OFFSITE_LOCAL_DIR/$ENC_NAME" "$OFFSITE_LOCAL_DIR/$ENC_SHA_NAME" || return 1
      (
        cd -- "$OFFSITE_LOCAL_DIR" && sha256sum -c "$ENC_SHA_NAME"
      ) || return 1
      ;;
    *)
      echo "Unsupported OFFSITE_TRANSPORT: $OFFSITE_TRANSPORT" >&2
      return 1
      ;;
  esac
}

write_local_mirror() {
  if [[ -z "$LOCAL_MIRROR_DIR" ]]; then
    return 0
  fi
  mkdir -p -- "$LOCAL_MIRROR_DIR" || return 1
  chmod 700 -- "$LOCAL_MIRROR_DIR" || return 1
  cp -- "$ENC_PATH" "$LOCAL_MIRROR_DIR/$ENC_NAME" || return 1
  cp -- "$ENC_SHA_PATH" "$LOCAL_MIRROR_DIR/$ENC_SHA_NAME" || return 1
  chmod 600 -- "$LOCAL_MIRROR_DIR/$ENC_NAME" "$LOCAL_MIRROR_DIR/$ENC_SHA_NAME" || return 1
  (
    cd -- "$LOCAL_MIRROR_DIR" && sha256sum -c "$ENC_SHA_NAME"
  ) || return 1
}

RECEIPT_PATH="$BACKUP_DIR/last-offsite-sync.json"

write_receipt() {
  local status="$1"
  local error_message="${2:-}"
  local local_mirror_status="${3:-skipped}"
  local remote_status="${4:-ok}"
  node -e '
const fs = require("fs");
const path = require("path");
const [receiptPath, status, stamp, transport, artifact, sha256, includesUploads, errorMessage, localMirrorStatus, localMirrorDir, remoteStatus] = process.argv.slice(1);
const nowIso = new Date().toISOString();
let prev = {};
try {
  if (fs.existsSync(receiptPath)) {
    const parsed = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    if (parsed && typeof parsed === "object") prev = parsed;
  }
} catch {}

const isOk = status === "ok";
const prevSuccess =
  typeof prev.lastSuccessTimestamp === "string" && prev.lastSuccessTimestamp.trim()
    ? prev.lastSuccessTimestamp
    : prev.status === "ok" && typeof prev.timestamp === "string" && prev.timestamp.trim()
      ? prev.timestamp
      : null;

const receipt = {
  timestamp: nowIso,
  lastAttemptTimestamp: nowIso,
  lastSuccessTimestamp: isOk ? nowIso : prevSuccess,
  stamp: isOk ? stamp : (prev.stamp || stamp || null),
  transport,
  encryptedArtifact: isOk ? artifact : (prev.encryptedArtifact || null),
  encryptedSha256: isOk ? sha256 : (prev.encryptedSha256 || null),
  includesUploads: isOk ? includesUploads === "true" : Boolean(prev.includesUploads),
  localMirrorStatus,
  localMirrorDir: localMirrorDir || null,
  remoteStatus,
  status,
  errorMessage: isOk ? null : (errorMessage || "Offsite sync failed"),
};

const dir = path.dirname(receiptPath);
const tmpPath = path.join(dir, `.${path.basename(receiptPath)}.${process.pid}.${Date.now()}.tmp`);
fs.writeFileSync(tmpPath, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(tmpPath, receiptPath);
' "$RECEIPT_PATH" "$status" "$STAMP" "$OFFSITE_TRANSPORT" "$ENC_NAME" "$SHA256_HEX" "$INCLUDES_UPLOADS" "$error_message" "$local_mirror_status" "$LOCAL_MIRROR_DIR" "$remote_status"
}

LOCAL_MIRROR_STATUS="skipped"
if [[ -n "$LOCAL_MIRROR_DIR" ]]; then
  if write_local_mirror; then
    LOCAL_MIRROR_STATUS="ok"
  else
    LOCAL_MIRROR_STATUS="error"
  fi
fi

REMOTE_STATUS="ok"
if ! upload_offsite; then
  REMOTE_STATUS="error"
fi

if [[ "$LOCAL_MIRROR_STATUS" == "error" || "$REMOTE_STATUS" == "error" ]]; then
  ERR_MSG="Backup sync failed (localMirror=${LOCAL_MIRROR_STATUS}, remote=${REMOTE_STATUS}, transport=${OFFSITE_TRANSPORT})"
  write_receipt "error" "$ERR_MSG" "$LOCAL_MIRROR_STATUS" "$REMOTE_STATUS" || true
  echo "OFFSITE_SYNC_FAILED stamp=$STAMP transport=$OFFSITE_TRANSPORT localMirror=$LOCAL_MIRROR_STATUS remote=$REMOTE_STATUS" >&2
  exit 1
fi

write_receipt "ok" "" "$LOCAL_MIRROR_STATUS" "$REMOTE_STATUS"

echo "OFFSITE_SYNC_OK stamp=$STAMP transport=$OFFSITE_TRANSPORT localMirror=$LOCAL_MIRROR_STATUS artifact=$ENC_NAME sha256=$SHA256_HEX"
