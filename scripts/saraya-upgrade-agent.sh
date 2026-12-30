#!/usr/bin/env bash
set -euo pipefail
umask 077

# ==============================================================================
# Saraya Medical ERP — Hospital-Side Safe Outbound Upgrade Agent (Wave 4B)
# Outbound-only HTTPS pull from https://licenses.alsarayatech.ly/api/v1/fleet/sync
# Verifies RS256 directive + SemVer upgrade path, pre-pulls pinned images,
# respects maintenance window / local approval, enforces pre-upgrade backup,
# verifies /api/health/ready, and auto-rolls back on failure.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CORE_SCRIPT="${SCRIPT_DIR}/upgrade-agent-core.cjs"
NODE_BIN="${NODE_BIN:-node}"
DOCKER_BIN="${DOCKER_BIN:-docker}"

DRY_RUN=false
CLI_APPROVE_VERSION=""
ENV_CONFIG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --approve-version)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --approve-version requires a SemVer argument." >&2
        exit 1
      fi
      CLI_APPROVE_VERSION="$2"
      shift 2
      ;;
    --env-config)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --env-config requires a file path." >&2
        exit 1
      fi
      ENV_CONFIG="$2"
      shift 2
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -n "${ENV_CONFIG}" ]]; then
  if [[ ! -f "${ENV_CONFIG}" ]]; then
    echo "ERROR: Env config file not found: ${ENV_CONFIG}" >&2
    exit 1
  fi
  # shellcheck disable=SC1090
  source "${ENV_CONFIG}"
fi

node_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$1"
  else
    printf '%s' "$1"
  fi
}

CORE_NODE_PATH="$(node_path "${CORE_SCRIPT}")"

SARAYA_LICENSE_SERVER_URL="${SARAYA_LICENSE_SERVER_URL:-}"
SARAYA_LICENSE_SERVER_URL="${SARAYA_LICENSE_SERVER_URL%/}"
DEPLOY_DIR="${DEPLOY_DIR:-/opt/saraya-erp}"
if [[ -z "${ENV_FILE:-}" ]]; then
  if [[ -f "${DEPLOY_DIR}/.env.production" ]]; then
    ENV_FILE="${DEPLOY_DIR}/.env.production"
  else
    ENV_FILE="${DEPLOY_DIR}/.env"
  fi
fi
COMPOSE_FILE="${COMPOSE_FILE:-${DEPLOY_DIR}/docker-compose.production.yml}"
COMPOSE_EXTRA_FILES="${COMPOSE_EXTRA_FILES:-}"
STATE_DIR="${STATE_DIR:-/var/lib/saraya-upgrade-agent}"
MACHINE_ID_FILE="${MACHINE_ID_FILE:-${DEPLOY_DIR}/data/license/machine.id}"
PUBLIC_KEY_FILE="${PUBLIC_KEY_FILE:-${DEPLOY_DIR}/data/license/public.key}"
LICENSE_ID="${LICENSE_ID:-}"
FLEET_AUTH_TOKEN_FILE="${FLEET_AUTH_TOKEN_FILE:-}"
SARAYA_FLEET_AUTH_TOKEN="${SARAYA_FLEET_AUTH_TOKEN:-}"
if [[ -z "${SARAYA_FLEET_AUTH_TOKEN}" && -n "${FLEET_AUTH_TOKEN_FILE}" && -f "${FLEET_AUTH_TOKEN_FILE}" ]]; then
  SARAYA_FLEET_AUTH_TOKEN="$(tr -d '\r\n' < "${FLEET_AUTH_TOKEN_FILE}")"
fi
CURRENT_VERSION_FILE="${CURRENT_VERSION_FILE:-${STATE_DIR}/current-version}"
RELEASE_CHANNEL="${RELEASE_CHANNEL:-stable}"
ALLOWED_IMAGE_PREFIX="${ALLOWED_IMAGE_PREFIX:-ghcr.io/aymanmj/saraya-}"
BACKEND_CONTAINER="${BACKEND_CONTAINER:-saraya_backend}"
NGINX_CONTAINER="${NGINX_CONTAINER:-saraya_nginx}"
HEALTH_READY_URL="${HEALTH_READY_URL:-}"
HEALTH_CACERT="${HEALTH_CACERT:-}"
HEALTH_CHECK_CMD="${HEALTH_CHECK_CMD:-}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-120}"
HEALTH_INTERVAL_SEC="${HEALTH_INTERVAL_SEC:-3}"
AGENT_TZ="${AGENT_TZ:-Africa/Tripoli}"
AGENT_NOW_ISO="${AGENT_NOW_ISO:-}"
GIT_SHA="${SARAYA_GIT_SHA:-}"
SCHEMA_HEAD="${SARAYA_SCHEMA_HEAD:-}"

PRE_UPGRADE_BACKUP_CMD="${PRE_UPGRADE_BACKUP_CMD:-${DOCKER_BIN} exec saraya_backup bash /opt/saraya-erp/scripts/backup.sh && ${DOCKER_BIN} exec saraya_backup bash /opt/saraya-erp/scripts/verify-backup.sh}"
COMPOSE_UP_CMD_OVERRIDE="${COMPOSE_UP_CMD:-}"
NGINX_RELOAD_CMD="${NGINX_RELOAD_CMD:-}"

COMPOSE_EXTRA_ARGS=()
if [[ -n "${COMPOSE_EXTRA_FILES}" ]]; then
  IFS=':' read -r -a _extra_list <<< "${COMPOSE_EXTRA_FILES}"
  for _extra_file in "${_extra_list[@]}"; do
    if [[ -n "${_extra_file}" && -f "${_extra_file}" ]]; then
      COMPOSE_EXTRA_ARGS+=(-f "${_extra_file}")
    fi
  done
else
  for _auto_overlay in \
    "${DEPLOY_DIR}/docker-compose.vault-tls.override.yml" \
    "${DEPLOY_DIR}/docker-compose.pitr.yml"; do
    if [[ -f "${_auto_overlay}" ]]; then
      COMPOSE_EXTRA_ARGS+=(-f "${_auto_overlay}")
    fi
  done
fi

run_compose_up() {
  if [[ -n "${COMPOSE_UP_CMD_OVERRIDE}" ]]; then
    eval "${COMPOSE_UP_CMD_OVERRIDE}" || return 1
  else
    "${DOCKER_BIN}" compose -f "${COMPOSE_FILE}" ${COMPOSE_EXTRA_ARGS[@]+"${COMPOSE_EXTRA_ARGS[@]}"} --env-file "${ENV_FILE}" up -d backend frontend || return 1
  fi
  if [[ -n "${NGINX_RELOAD_CMD}" ]]; then
    eval "${NGINX_RELOAD_CMD}" || true
  elif [[ -z "${COMPOSE_UP_CMD_OVERRIDE}" ]]; then
    "${DOCKER_BIN}" exec "${NGINX_CONTAINER}" nginx -s reload >/dev/null 2>&1 || true
  fi
  return 0
}

if [[ -z "${SARAYA_LICENSE_SERVER_URL}" ]]; then
  echo "ERROR: SARAYA_LICENSE_SERVER_URL is required." >&2
  exit 1
fi

case "${SARAYA_LICENSE_SERVER_URL}" in
  https://*|http://127.0.0.1*|http://localhost*) ;;
  *)
    echo "ERROR: SARAYA_LICENSE_SERVER_URL must use https:// (http allowed only on loopback for testing)." >&2
    exit 1
    ;;
esac

if [[ ! -f "${PUBLIC_KEY_FILE}" ]]; then
  echo "ERROR: PUBLIC_KEY_FILE not found: ${PUBLIC_KEY_FILE}" >&2
  exit 1
fi

MACHINE_ID="${SARAYA_MACHINE_ID:-}"
if [[ -z "${MACHINE_ID}" && -f "${MACHINE_ID_FILE}" ]]; then
  MACHINE_ID="$(tr -d '\r\n' < "${MACHINE_ID_FILE}")"
fi
if [[ -z "${MACHINE_ID}" ]]; then
  echo "ERROR: Could not determine machineId (set SARAYA_MACHINE_ID or MACHINE_ID_FILE)." >&2
  exit 1
fi

CURRENT_VERSION="${SARAYA_CURRENT_VERSION:-}"
if [[ -z "${CURRENT_VERSION}" && -f "${CURRENT_VERSION_FILE}" ]]; then
  CURRENT_VERSION="$(tr -d '\r\n' < "${CURRENT_VERSION_FILE}")"
fi
if [[ -z "${CURRENT_VERSION}" && -f "${DEPLOY_DIR}/release-manifest.json" ]]; then
  CURRENT_VERSION="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${DEPLOY_DIR}/release-manifest.json")" --field version)"
fi
if [[ -z "${CURRENT_VERSION}" ]]; then
  echo "ERROR: Could not determine installed SemVer (set SARAYA_CURRENT_VERSION or CURRENT_VERSION_FILE)." >&2
  exit 1
fi

mkdir -p "${STATE_DIR}"
STATE_FILE="${STATE_DIR}/state.json"
APPROVAL_FILE="${STATE_DIR}/approved-upgrade.version"
LOCK_DIR="${STATE_DIR}/agent.lock"
LOCK_OWNED=false

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/saraya-upgrade-agent.XXXXXX")"
cleanup() {
  rm -rf "${WORK_DIR}"
  if [[ "${LOCK_OWNED}" == "true" ]]; then
    rm -rf "${LOCK_DIR}"
  fi
}
trap cleanup EXIT

acquire_lock() {
  if mkdir "${LOCK_DIR}" 2>/dev/null; then
    echo "$$" > "${LOCK_DIR}/pid"
    LOCK_OWNED=true
    return 0
  fi
  if [[ -f "${LOCK_DIR}/pid" ]]; then
    local existing_pid
    existing_pid="$(cat "${LOCK_DIR}/pid" 2>/dev/null || true)"
    if [[ -n "${existing_pid}" ]] && ! kill -0 "${existing_pid}" 2>/dev/null; then
      rm -rf "${LOCK_DIR}"
      mkdir "${LOCK_DIR}"
      echo "$$" > "${LOCK_DIR}/pid"
      LOCK_OWNED=true
      return 0
    fi
  fi
  echo "UPGRADE_AGENT_LOCKED another instance is already running." >&2
  exit 0
}

acquire_lock

build_json() {
  "${NODE_BIN}" -e '
    const obj = {};
    for (let i = 1; i < process.argv.length; i += 2) {
      const k = process.argv[i];
      const v = process.argv[i + 1];
      if (v !== "") obj[k] = v;
    }
    process.stdout.write(JSON.stringify(obj));
  ' -- "$@"
}

report_status() {
  local status="$1"
  local target_version="$2"
  local report_current_version="$3"
  local directive_version="$4"
  local message="$5"

  if [[ "${DRY_RUN}" == "true" ]]; then
    return 0
  fi

  local payload
  payload="$(build_json \
    machineId "${MACHINE_ID}" \
    licenseId "${LICENSE_ID}" \
    targetVersion "${target_version}" \
    currentVersion "${report_current_version}" \
    directiveVersion "${directive_version}" \
    status "${status}" \
    message "${message}" \
    gitSha "${GIT_SHA}" \
    schemaMigrationHead "${SCHEMA_HEAD}")"

  local fleet_headers=(-H "Content-Type: application/json")
  if [[ -n "${SARAYA_FLEET_AUTH_TOKEN}" ]]; then
    fleet_headers+=(-H "X-Saraya-Fleet-Token: ${SARAYA_FLEET_AUTH_TOKEN}")
  fi

  curl -fsS --max-time 15 \
    -X POST \
    "${fleet_headers[@]}" \
    -d "${payload}" \
    "${SARAYA_LICENSE_SERVER_URL}/api/v1/fleet/upgrade-report" >/dev/null || true
}

wait_for_ready() {
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SEC ))
  while (( $(date +%s) <= deadline )); do
    local body_file="${WORK_DIR}/ready.json"
    if [[ -n "${HEALTH_CHECK_CMD}" ]]; then
      if eval "${HEALTH_CHECK_CMD}" > "${body_file}" 2>/dev/null && grep -qE '"ready"[[:space:]]*:[[:space:]]*true' "${body_file}"; then
        return 0
      fi
    elif [[ -n "${HEALTH_READY_URL}" ]]; then
      local curl_args=(-sS --max-time 5 -o "${body_file}" -w '%{http_code}')
      if [[ -n "${HEALTH_CACERT}" ]]; then
        curl_args+=(--cacert "${HEALTH_CACERT}")
      fi
      local code
      code="$(curl "${curl_args[@]}" "${HEALTH_READY_URL}" 2>/dev/null || printf '000')"
      if [[ "${code}" == "200" ]] && grep -qE '"ready"[[:space:]]*:[[:space:]]*true' "${body_file}"; then
        return 0
      fi
    else
      if "${DOCKER_BIN}" exec "${BACKEND_CONTAINER}" curl -fsS --max-time 5 http://127.0.0.1:3000/api/health/ready > "${body_file}" 2>/dev/null \
        && grep -qE '"ready"[[:space:]]*:[[:space:]]*true' "${body_file}"; then
        return 0
      fi
    fi
    sleep "${HEALTH_INTERVAL_SEC}"
  done
  return 1
}

# 1. Poll Control Plane outbound-only fleet sync endpoint
SYNC_PAYLOAD="$(build_json \
  machineId "${MACHINE_ID}" \
  licenseId "${LICENSE_ID}" \
  currentVersion "${CURRENT_VERSION}" \
  releaseChannel "${RELEASE_CHANNEL}" \
  gitSha "${GIT_SHA}" \
  schemaMigrationHead "${SCHEMA_HEAD}")"

SYNC_HEADERS=(-H "Content-Type: application/json")
if [[ -n "${SARAYA_FLEET_AUTH_TOKEN}" ]]; then
  SYNC_HEADERS+=(-H "X-Saraya-Fleet-Token: ${SARAYA_FLEET_AUTH_TOKEN}")
fi

SYNC_RESP_FILE="${WORK_DIR}/sync.json"
if ! curl -fsS --max-time 20 \
  -X POST \
  "${SYNC_HEADERS[@]}" \
  -d "${SYNC_PAYLOAD}" \
  "${SARAYA_LICENSE_SERVER_URL}/api/v1/fleet/sync" \
  -o "${SYNC_RESP_FILE}"; then
  echo "ERROR: Failed to reach ${SARAYA_LICENSE_SERVER_URL}/api/v1/fleet/sync" >&2
  exit 1
fi

DIRECTIVE_TOKEN="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${SYNC_RESP_FILE}")" --field upgradeDirective)"
if [[ -z "${DIRECTIVE_TOKEN}" ]]; then
  echo "UPGRADE_AGENT_IDLE version=${CURRENT_VERSION}"
  exit 0
fi

# 2. Verify RS256 signature, machineId binding, pinned imageTag, registry prefix, SemVer path, and anti-loop state
TOKEN_FILE="${WORK_DIR}/directive.jwt"
VERIFY_FILE="${WORK_DIR}/verify.json"
printf '%s' "${DIRECTIVE_TOKEN}" > "${TOKEN_FILE}"

VERIFY_ARGS=(
  verify-directive
  --token-file "$(node_path "${TOKEN_FILE}")"
  --public-key "$(node_path "${PUBLIC_KEY_FILE}")"
  --machine-id "${MACHINE_ID}"
  --current-version "${CURRENT_VERSION}"
  --state-file "$(node_path "${STATE_FILE}")"
  --allowed-prefix "${ALLOWED_IMAGE_PREFIX}"
)
if [[ -n "${AGENT_NOW_ISO}" ]]; then
  VERIFY_ARGS+=(--now "${AGENT_NOW_ISO}")
fi

VERIFY_EXIT=0
"${NODE_BIN}" "${CORE_NODE_PATH}" "${VERIFY_ARGS[@]}" > "${VERIFY_FILE}" || VERIFY_EXIT=$?

if [[ "${VERIFY_EXIT}" -ne 0 ]]; then
  REASON="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field reason)"
  echo "UPGRADE_AGENT_BLOCKED reason=${REASON}" >&2
  report_status "BLOCKED" "" "${CURRENT_VERSION}" "" "${REASON:-Directive verification failed}"
  exit 1
fi

ALREADY_AT_TARGET="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field alreadyAtTarget)"
SKIP_LOOP="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field skipLoop)"
TARGET_VERSION="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.targetVersion)"
IMAGE_TAG="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.imageTag)"
BACKEND_IMAGE="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.backendImage)"
FRONTEND_IMAGE="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.frontendImage)"
UPGRADE_POLICY="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.upgradePolicy)"
MAINTENANCE_WINDOW="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.maintenanceWindow)"
DIRECTIVE_VERSION="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${VERIFY_FILE}")" --field directive.directiveVersion)"

if [[ "${ALREADY_AT_TARGET}" == "true" ]]; then
  echo "UPGRADE_AGENT_ALREADY_AT_TARGET version=${TARGET_VERSION}"
  exit 0
fi

if [[ "${SKIP_LOOP}" == "true" ]]; then
  echo "UPGRADE_AGENT_SKIPPED_LOOP version=${TARGET_VERSION} directiveVersion=${DIRECTIVE_VERSION}"
  exit 0
fi

# 3. Determine local approval and evaluate execution window gate
APPROVE_VERSION="${CLI_APPROVE_VERSION}"
if [[ -z "${APPROVE_VERSION}" && -f "${APPROVAL_FILE}" ]]; then
  APPROVE_VERSION="$(tr -d '\r\n' < "${APPROVAL_FILE}")"
fi

GATE_ARGS=(
  check-window
  --policy "${UPGRADE_POLICY}"
  --window "${MAINTENANCE_WINDOW}"
  --target-version "${TARGET_VERSION}"
  --tz "${AGENT_TZ}"
)
if [[ -n "${APPROVE_VERSION}" ]]; then
  GATE_ARGS+=(--approve-version "${APPROVE_VERSION}")
fi
if [[ -n "${AGENT_NOW_ISO}" ]]; then
  GATE_ARGS+=(--now "${AGENT_NOW_ISO}")
fi

GATE_FILE="${WORK_DIR}/gate.json"
"${NODE_BIN}" "${CORE_NODE_PATH}" "${GATE_ARGS[@]}" > "${GATE_FILE}"
CAN_APPLY="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${GATE_FILE}")" --field canApply)"
GATE_REASON="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${GATE_FILE}")" --field reason)"

if [[ "${DRY_RUN}" == "true" ]]; then
  echo "UPGRADE_AGENT_DRY_RUN target=${TARGET_VERSION} tag=${IMAGE_TAG} policy=${UPGRADE_POLICY} window=${MAINTENANCE_WINDOW} canApply=${CAN_APPLY} reason=${GATE_REASON}"
  exit 0
fi

# 4. Zero-downtime Pre-Pull of pinned backend & frontend images
if ! "${DOCKER_BIN}" pull "${BACKEND_IMAGE}" || ! "${DOCKER_BIN}" pull "${FRONTEND_IMAGE}"; then
  MSG="Failed to pre-pull pinned images (${BACKEND_IMAGE}, ${FRONTEND_IMAGE})."
  echo "UPGRADE_AGENT_FAILED reason=${MSG}" >&2
  report_status "FAILED" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "${MSG}"
  exit 1
fi

report_status "PRE_PULLED" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "Images pre-pulled cleanly; checking execution gate."

# 5. Respect maintenance window or local approval gate
if [[ "${CAN_APPLY}" != "true" ]]; then
  echo "UPGRADE_AGENT_DEFERRED target=${TARGET_VERSION} reason=${GATE_REASON}"
  exit 0
fi

# 6. Mandatory Pre-Upgrade Backup & Integrity Verification (OPS06)
if ! eval "${PRE_UPGRADE_BACKUP_CMD}"; then
  MSG="Pre-upgrade backup or verification failed; upgrade aborted before modifying .env or containers."
  echo "UPGRADE_AGENT_FAILED reason=${MSG}" >&2
  report_status "FAILED" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "${MSG}"
  exit 1
fi

# 7. Apply Upgrade Atomically & Verify Readiness
report_status "IN_PROGRESS" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "Backup verified; applying pinned IMAGE_TAG=${IMAGE_TAG}."

if [[ ! -f "${ENV_FILE}" ]]; then
  MSG="ENV_FILE not found: ${ENV_FILE}"
  echo "UPGRADE_AGENT_FAILED reason=${MSG}" >&2
  report_status "FAILED" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "${MSG}"
  exit 1
fi

ENV_BAK="${STATE_DIR}/env.pre-upgrade.bak"
cp "${ENV_FILE}" "${ENV_BAK}"

TAG_UPDATE_FILE="${WORK_DIR}/env-update.json"
"${NODE_BIN}" "${CORE_NODE_PATH}" update-env-tag \
  --env-file "$(node_path "${ENV_FILE}")" \
  --image-tag "${IMAGE_TAG}" > "${TAG_UPDATE_FILE}"
PREVIOUS_TAG="$("${NODE_BIN}" "${CORE_NODE_PATH}" read-json-field --file "$(node_path "${TAG_UPDATE_FILE}")" --field previousTag)"

UPGRADE_OK=true
FAIL_REASON=""
if ! run_compose_up; then
  UPGRADE_OK=false
  FAIL_REASON="docker compose up failed for IMAGE_TAG=${IMAGE_TAG}."
elif ! wait_for_ready; then
  UPGRADE_OK=false
  FAIL_REASON="Readiness check timed out after ${HEALTH_TIMEOUT_SEC}s."
fi

# 8. Automatic Rollback on Any Failure
if [[ "${UPGRADE_OK}" != "true" ]]; then
  cp "${ENV_BAK}" "${ENV_FILE}"
  ROLLBACK_STATUS="restored .env"
  if run_compose_up && wait_for_ready; then
    ROLLBACK_STATUS="rollback healthy (${PREVIOUS_TAG:-previous})"
  else
    ROLLBACK_STATUS="rollback triggered; manual readiness verification required"
  fi
  "${NODE_BIN}" "${CORE_NODE_PATH}" write-state \
    --state-file "$(node_path "${STATE_FILE}")" \
    --status "ROLLED_BACK" \
    --target-version "${TARGET_VERSION}" \
    --directive-version "${DIRECTIVE_VERSION}" \
    --rolled-back >/dev/null
  MSG="${FAIL_REASON} Auto-rollback: ${ROLLBACK_STATUS}."
  echo "UPGRADE_AGENT_ROLLED_BACK target=${TARGET_VERSION} reason=${MSG}" >&2
  report_status "ROLLED_BACK" "${TARGET_VERSION}" "${CURRENT_VERSION}" "${DIRECTIVE_VERSION}" "${MSG}"
  exit 1
fi

# 9. Confirm Success
if [[ -n "${CURRENT_VERSION_FILE}" ]]; then
  mkdir -p "$(dirname "${CURRENT_VERSION_FILE}")"
  printf '%s\n' "${TARGET_VERSION}" > "${CURRENT_VERSION_FILE}"
fi
rm -f "${APPROVAL_FILE}"

"${NODE_BIN}" "${CORE_NODE_PATH}" write-state \
  --state-file "$(node_path "${STATE_FILE}")" \
  --status "SUCCEEDED" \
  --target-version "${TARGET_VERSION}" \
  --directive-version "${DIRECTIVE_VERSION}" >/dev/null

report_status "SUCCEEDED" "${TARGET_VERSION}" "${TARGET_VERSION}" "${DIRECTIVE_VERSION}" "Upgrade to v${TARGET_VERSION} (${IMAGE_TAG}) verified ready."
echo "UPGRADE_AGENT_SUCCEEDED version=${TARGET_VERSION} tag=${IMAGE_TAG}"
