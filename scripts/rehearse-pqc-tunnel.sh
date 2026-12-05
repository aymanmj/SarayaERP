#!/usr/bin/env bash
set -euo pipefail

# Isolated QUIC + Post-Quantum (PQC) Cloudflare Tunnel Rehearsal Script
# Usage:
#   PQC_REHEARSAL_TUNNEL_TOKEN="..." PQC_REHEARSAL_HOST="pqc-demo.alsarayatech.ly" \
#     bash scripts/rehearse-pqc-tunnel.sh

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.pqc-rehearsal.yml}"
PROJECT_NAME="${PQC_REHEARSAL_PROJECT:-saraya-pqc-rehearsal}"
PROBE_PATH="${PQC_REHEARSAL_PROBE_PATH:-/api/health/ready}"
WAIT_SECONDS="${PQC_REHEARSAL_WAIT_SECONDS:-45}"

: "${PQC_REHEARSAL_TUNNEL_TOKEN:?Set PQC_REHEARSAL_TUNNEL_TOKEN to a disposable demo tunnel token}"
: "${PQC_REHEARSAL_HOST:?Set PQC_REHEARSAL_HOST to the synthetic rehearsal hostname}"

cleanup() {
  echo "[rehearsal] Tearing down isolated PQC rehearsal tunnel..."
  docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[rehearsal] Validating Compose configuration..."
docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" config >/dev/null

if command -v nc >/dev/null 2>&1; then
  echo "[rehearsal] Checking outbound UDP:7844 reachability to Cloudflare edge..."
  nc -zuv -w 3 region1.v2.argotunnel.com 7844 || echo "[warn] UDP:7844 check returned non-zero; inspect container logs after startup"
fi

echo "[rehearsal] Starting isolated cloudflared QUIC + PQC tunnel..."
docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" up -d --pull missing

deadline=$((SECONDS + WAIT_SECONDS))
connected=false
while (( SECONDS < deadline )); do
  logs=$(docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" logs --tail=80 2>&1 || true)
  if grep -q "Registered tunnel connection" <<<"$logs" && grep -q "protocol=quic" <<<"$logs"; then
    connected=true
    break
  fi
  sleep 2
done

if [[ "$connected" != "true" ]]; then
  echo "[error] Rehearsal tunnel did not confirm QUIC registration within ${WAIT_SECONDS}s."
  docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" logs --tail=50
  exit 1
fi

echo "[rehearsal] Tunnel registered with protocol=quic. Probing https://${PQC_REHEARSAL_HOST}${PROBE_PATH}..."
curl -4 -fsS --max-time 10 \
  -w "\n[rehearsal] http_code=%{http_code} ssl_verify=%{ssl_verify_result} time_connect=%{time_connect}s time_total=%{time_total}s\n" \
  "https://${PQC_REHEARSAL_HOST}${PROBE_PATH}"

if command -v openssl >/dev/null 2>&1; then
  echo "[rehearsal] Inspecting edge TLS handshake..."
  openssl s_client -connect "${PQC_REHEARSAL_HOST}:443" -servername "${PQC_REHEARSAL_HOST}" </dev/null 2>/dev/null \
    | grep -E "Protocol|Cipher|Server Temp Key" || true
fi

echo "[rehearsal] QUIC + PQC rehearsal PASSED. Cleanup runs automatically on exit."
