#!/bin/bash
# ==============================================================================
# Saraya Medical ERP — Controlled Release Upgrade & Safe Rollback CLI
# Usage:
#   Upgrade : bash scripts/upgrade-release.sh --to <vX.Y.Z|sha-commit> [options]
#   Rollback: bash scripts/upgrade-release.sh --rollback [options]
# Options:
#   --compose-file <path>   (default: docker-compose.production.yml)
#   --env-file <path>       (default: .env.production)
#   --project <name>        (optional docker compose -p name)
#   --skip-backup           (not recommended; emergency use only)
# ==============================================================================

set -euo pipefail

TARGET_TAG=""
ROLLBACK_MODE=false
COMPOSE_FILE="docker-compose.production.yml"
EXTRA_COMPOSE_FILES=()
ENV_FILE=".env.production"
PROJECT_NAME=""
SKIP_BACKUP=false
LAST_GOOD_FILE=".last-known-good-tag"
MIN_FREE_KB=2097152 # 2 GB

usage() {
  cat <<'EOF'
Usage:
  bash scripts/upgrade-release.sh --to <vX.Y.Z|sha-...> [--compose-file ...] [--extra-compose-file ...] [--env-file ...] [--project ...]
  bash scripts/upgrade-release.sh --rollback [--compose-file ...] [--extra-compose-file ...] [--env-file ...] [--project ...]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --to)
      TARGET_TAG="${2:-}"
      shift 2
      ;;
    --rollback)
      ROLLBACK_MODE=true
      shift
      ;;
    --compose-file)
      COMPOSE_FILE="${2:-}"
      shift 2
      ;;
    --extra-compose-file)
      EXTRA_COMPOSE_FILES+=("${2:-}")
      shift 2
      ;;
    --env-file)
      ENV_FILE="${2:-}"
      shift 2
      ;;
    --project)
      PROJECT_NAME="${2:-}"
      shift 2
      ;;
    --skip-backup)
      SKIP_BACKUP=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "[ERROR] Compose file not found: $COMPOSE_FILE" >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "[ERROR] Env file not found: $ENV_FILE" >&2
  exit 1
fi

for extra_file in "${EXTRA_COMPOSE_FILES[@]}"; do
  if [[ -z "$extra_file" || ! -f "$extra_file" ]]; then
    echo "[ERROR] Extra compose file not found: $extra_file" >&2
    exit 1
  fi
done

if grep -Eq '^CLEARINGHOUSE_MTLS_CERT_FILE=.+' "$ENV_FILE" && [[ ${#EXTRA_COMPOSE_FILES[@]} -eq 0 ]]; then
  if ! grep -Eq 'saraya-partner-tls|site-mtls' "$COMPOSE_FILE"; then
    echo "[WARN] $ENV_FILE defines CLEARINGHOUSE_MTLS_CERT_FILE, but no --extra-compose-file was supplied and $COMPOSE_FILE does not mount site-mtls." >&2
    echo "[WARN] If a local mTLS/partner-network override file exists, pass it via --extra-compose-file <path> so backend keeps access to /run/saraya-partner-tls." >&2
  fi
fi

is_immutable_tag() {
  local tag="$1"
  [[ "$tag" =~ ^(sha-[0-9a-f]{7,40}|v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$ ]]
}

if [[ "$ROLLBACK_MODE" == "true" ]]; then
  if [[ ! -f "$LAST_GOOD_FILE" ]]; then
    echo "[ERROR] Cannot rollback: $LAST_GOOD_FILE does not exist." >&2
    exit 1
  fi
  TARGET_TAG=$(tr -d '[:space:]' < "$LAST_GOOD_FILE")
  if ! is_immutable_tag "$TARGET_TAG"; then
    echo "[ERROR] Stored rollback tag '$TARGET_TAG' is invalid." >&2
    exit 1
  fi
  echo "[ROLLBACK] Restoring pinned tag: $TARGET_TAG"
else
  if [[ -z "$TARGET_TAG" ]]; then
    echo "[ERROR] --to <tag> or --rollback is required." >&2
    usage
    exit 1
  fi
  if ! is_immutable_tag "$TARGET_TAG"; then
    echo "[ERROR] Forbidden tag '$TARGET_TAG'. Only SemVer (vX.Y.Z) or immutable sha-<commit> tags are allowed; ':latest' is forbidden." >&2
    exit 1
  fi
fi

# Check free disk space on root / docker var filesystem
avail_kb=$(df -Pk . | awk 'NR==2 {print $4}')
if [[ -n "$avail_kb" && "$avail_kb" -lt "$MIN_FREE_KB" ]]; then
  echo "[ERROR] Less than 2 GB free disk space available (${avail_kb} KB). Run docker image prune before upgrading." >&2
  exit 1
fi

unset IMAGE_TAG GITHUB_REPOSITORY_OWNER

compose_cmd=(docker compose)
if [[ -n "$PROJECT_NAME" ]]; then
  compose_cmd+=(-p "$PROJECT_NAME")
fi
compose_cmd+=(--env-file "$ENV_FILE" -f "$COMPOSE_FILE")
for extra_file in "${EXTRA_COMPOSE_FILES[@]}"; do
  compose_cmd+=(-f "$extra_file")
done

current_tag=$(grep -E '^IMAGE_TAG=' "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- | tr -d '[:space:]' || true)
if [[ -n "$current_tag" && "$ROLLBACK_MODE" == "false" && "$current_tag" != "$TARGET_TAG" ]]; then
  echo "$current_tag" > "$LAST_GOOD_FILE"
  echo "[INFO] Recorded previous tag '$current_tag' into $LAST_GOOD_FILE"
fi

# Backup env file
cp "$ENV_FILE" "${ENV_FILE}.bak.$(date +%Y%m%d_%H%M%S)"

# Trigger pre-upgrade backup when backup service is available
if [[ "$SKIP_BACKUP" == "false" && "$ROLLBACK_MODE" == "false" ]]; then
  if "${compose_cmd[@]}" ps -q backup >/dev/null 2>&1 && [[ -n "$("${compose_cmd[@]}" ps -q backup)" ]]; then
    echo "[BACKUP] Executing verified backup before upgrade..."
    "${compose_cmd[@]}" exec -T backup bash /opt/saraya-erp/scripts/backup.sh
  else
    echo "[WARN] Backup worker container not found; ensure you hold a verified PostgreSQL backup before proceeding."
  fi
fi

# Pull candidate images first while updating IMAGE_TAG
if grep -q '^IMAGE_TAG=' "$ENV_FILE"; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=${TARGET_TAG}/" "$ENV_FILE"
else
  printf '\nIMAGE_TAG=%s\n' "$TARGET_TAG" >> "$ENV_FILE"
fi

echo "[PULL] Pulling saraya-backend & saraya-frontend for tag: $TARGET_TAG"
if ! "${compose_cmd[@]}" pull backend frontend; then
  echo "[ERROR] Image pull failed; restoring previous IMAGE_TAG if recorded." >&2
  if [[ -n "$current_tag" ]]; then
    sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=${current_tag}/" "$ENV_FILE"
  fi
  exit 1
fi

echo "[DEPLOY] Starting updated backend & frontend containers..."
if ! "${compose_cmd[@]}" up -d --pull never --wait --wait-timeout 300 backend frontend; then
  echo "[ERROR] Upgrade failed to reach healthy state!" >&2
  echo "  If schema migrations ran, restore DB from pre-upgrade backup using scripts/restore.sh BEFORE running --rollback." >&2
  exit 1
fi

echo "[VERIFY] Checking backend health readiness..."
"${compose_cmd[@]}" exec -T backend node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(async r=>{const t=await r.text(); if(!r.ok){console.error(t); process.exit(1);} console.log(t);})"

echo "[SUCCESS] Release '$TARGET_TAG' deployed and healthy."
