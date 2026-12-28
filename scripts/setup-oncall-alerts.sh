#!/usr/bin/env bash
set -euo pipefail
umask 077

# ==============================================================================
# Saraya ERP - Turnkey On-Call Alerting Installer (OPS09)
# Stages Prometheus + Alertmanager + Node Exporter config safely without secrets
# in Git, validates rules/config via promtool & amtool when Docker is available,
# and optionally launches the loopback-only stack.
# ==============================================================================

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

ALERTS_DIR="/opt/saraya-alerts"
DOCKER_NETWORK=""
VALIDATE_ONLY=false

usage() {
  cat <<'EOF'
Usage: bash scripts/setup-oncall-alerts.sh [options]

Options:
  --alerts-dir <dir>     Target directory to stage files (default: /opt/saraya-alerts)
  --network <name>       Docker network containing saraya_demo_backend (auto-detected if omitted)
  --validate-only        Stage files, render alertmanager.generated.yml, and validate without starting Docker Compose
  -h, --help             Show this help message

Required channel env vars (at least one channel):
  Telegram: ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID
  Webhook:  ALERT_WEBHOOK_URL (optional ALERT_WEBHOOK_BEARER_TOKEN)
  Email:    ALERT_EMAIL_TO + ALERT_EMAIL_FROM + ALERT_SMTP_SMARTHOST
            (optional ALERT_SMTP_USERNAME + ALERT_SMTP_PASSWORD)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --alerts-dir)
      [[ $# -ge 2 ]] || { echo "Missing value for --alerts-dir" >&2; exit 1; }
      ALERTS_DIR="$2"
      shift 2
      ;;
    --network)
      [[ $# -ge 2 ]] || { echo "Missing value for --network" >&2; exit 1; }
      DOCKER_NETWORK="$2"
      shift 2
      ;;
    --validate-only)
      VALIDATE_ONLY=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

REQUIRED_FILES=(
  "$REPO_ROOT/docker-compose.alerts.vps.yml"
  "$REPO_ROOT/monitoring/prometheus.vps.yml"
  "$REPO_ROOT/monitoring/alert.rules.yml"
  "$REPO_ROOT/scripts/render-alertmanager-config.sh"
)

for req in "${REQUIRED_FILES[@]}"; do
  if [[ ! -f "$req" ]]; then
    echo "Required source file missing: $req" >&2
    exit 1
  fi
done

mkdir -p -- "$ALERTS_DIR/monitoring" "$ALERTS_DIR/scripts"
chmod 700 -- "$ALERTS_DIR"

cp -- "$REPO_ROOT/docker-compose.alerts.vps.yml" "$ALERTS_DIR/docker-compose.alerts.vps.yml"
cp -- "$REPO_ROOT/monitoring/prometheus.vps.yml" "$ALERTS_DIR/monitoring/prometheus.vps.yml"
cp -- "$REPO_ROOT/monitoring/alert.rules.yml" "$ALERTS_DIR/monitoring/alert.rules.yml"
cp -- "$REPO_ROOT/scripts/render-alertmanager-config.sh" "$ALERTS_DIR/scripts/render-alertmanager-config.sh"

# Normalize CRLF -> LF safely if staged from a Windows checkout
for staged in \
  "$ALERTS_DIR/docker-compose.alerts.vps.yml" \
  "$ALERTS_DIR/monitoring/prometheus.vps.yml" \
  "$ALERTS_DIR/monitoring/alert.rules.yml" \
  "$ALERTS_DIR/scripts/render-alertmanager-config.sh"; do
  tr -d '\r' < "$staged" > "${staged}.lf"
  mv -- "${staged}.lf" "$staged"
done
chmod 700 -- "$ALERTS_DIR/scripts/render-alertmanager-config.sh"

AM_OUT="$ALERTS_DIR/alertmanager.generated.yml"
OUTPUT_PATH="$AM_OUT" bash "$ALERTS_DIR/scripts/render-alertmanager-config.sh"
if [[ "$(id -u)" -eq 0 ]]; then
  chown 0:65534 -- "$AM_OUT"
  chmod 640 -- "$AM_OUT"
else
  chmod 600 -- "$AM_OUT"
fi
chmod 755 -- "$ALERTS_DIR/monitoring"
chmod 644 -- "$ALERTS_DIR/monitoring/prometheus.vps.yml" "$ALERTS_DIR/monitoring/alert.rules.yml"

if [[ "${SKIP_DOCKER_VALIDATE:-false}" != "true" ]] && command -v docker >/dev/null 2>&1; then
  STAGED_ABS="$(cd -- "$ALERTS_DIR" && pwd -P)"
  echo "Validating Alertmanager config with amtool..."
  docker run --rm \
    -v "$STAGED_ABS/alertmanager.generated.yml:/etc/alertmanager/alertmanager.yml:ro" \
    --entrypoint amtool \
    prom/alertmanager:v0.27.0 \
    check-config /etc/alertmanager/alertmanager.yml

  echo "Validating Prometheus config and alert rules with promtool..."
  docker run --rm \
    -v "$STAGED_ABS/monitoring/prometheus.vps.yml:/etc/prometheus/prometheus.yml:ro" \
    -v "$STAGED_ABS/monitoring/alert.rules.yml:/etc/prometheus/alert.rules.yml:ro" \
    --entrypoint promtool \
    prom/prometheus:v2.55.1 \
    check config /etc/prometheus/prometheus.yml

  docker run --rm \
    -v "$STAGED_ABS/monitoring/alert.rules.yml:/etc/prometheus/alert.rules.yml:ro" \
    --entrypoint promtool \
    prom/prometheus:v2.55.1 \
    check rules /etc/prometheus/alert.rules.yml
fi

if [[ "$VALIDATE_ONLY" == "true" ]]; then
  echo "ONCALL_ALERTS_VALIDATED dir=$ALERTS_DIR config=$AM_OUT"
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required to launch the on-call alerting stack." >&2
  exit 1
fi

if [[ -z "$DOCKER_NETWORK" ]]; then
  DOCKER_NETWORK="$(docker network ls --format '{{.Name}}' | grep -E 'saraya.*_net$' | grep -v 'alerts' | head -n 1 || true)"
fi
if [[ -z "$DOCKER_NETWORK" ]]; then
  echo "Could not auto-detect Saraya Docker network. Pass --network <name>." >&2
  exit 1
fi

echo "Launching saraya-alerts stack on network: $DOCKER_NETWORK"
(
  cd -- "$ALERTS_DIR"
  SARAYA_DEMO_NETWORK="$DOCKER_NETWORK" \
    docker compose -p saraya-alerts -f docker-compose.alerts.vps.yml up -d
)

for url in "http://127.0.0.1:9090/-/ready" "http://127.0.0.1:9093/-/ready"; do
  ready=false
  for _ in $(seq 1 30); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 1
  done
  if [[ "$ready" != "true" ]]; then
    echo "Timed out waiting for $url" >&2
    exit 1
  fi
done

echo "ONCALL_ALERTS_READY dir=$ALERTS_DIR network=$DOCKER_NETWORK prometheus=http://127.0.0.1:9090 alertmanager=http://127.0.0.1:9093"
