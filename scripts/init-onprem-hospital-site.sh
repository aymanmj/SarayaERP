#!/usr/bin/env bash
set -euo pipefail
umask 077

# Bootstrap a production-hardened On-Premise LAN hospital deployment directory
# (outside git) with:
#   - Internal Hospital Root CA + SAN TLS certs for Nginx (HTTPS LAN) and Vault
#   - Vault TLS config + docker-compose.vault-tls.override.yml overlay
#   - .env.production with 7 distinct strong random secrets passing preflight
#   - Clean bootstrap admin password file
#   - Dual-Target DR sync config template & runner (Local NAS + Managed DR Vault)
#
# Usage:
#   bash scripts/init-onprem-hospital-site.sh \
#     --site-dir /opt/saraya-hospital \
#     --hospital-domain his.tripoli-medical.ly \
#     --lan-ip 192.168.10.20 \
#     [--image-tag v2.0.0-rc1] \
#     [--hospital-slug tripoli-medical] \
#     [--local-mirror-dir /mnt/saraya-nas-backup] \
#     [--dr-vault-endpoint https://dr-vault.alsarayatech.ly] \
#     [--force] \
#     [--skip-preflight]

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

SITE_DIR=""
HOSPITAL_DOMAIN=""
LAN_IP=""
IMAGE_TAG="v2.0.0-rc1"
HOSPITAL_SLUG=""
LOCAL_MIRROR_DIR="/mnt/saraya-nas-backup"
DR_VAULT_ENDPOINT="https://dr-vault.alsarayatech.ly"
FORCE="false"
SKIP_PREFLIGHT="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --site-dir)
      SITE_DIR="${2:-}"
      shift 2
      ;;
    --hospital-domain)
      HOSPITAL_DOMAIN="${2:-}"
      shift 2
      ;;
    --lan-ip)
      LAN_IP="${2:-}"
      shift 2
      ;;
    --image-tag)
      IMAGE_TAG="${2:-}"
      shift 2
      ;;
    --hospital-slug)
      HOSPITAL_SLUG="${2:-}"
      shift 2
      ;;
    --local-mirror-dir)
      LOCAL_MIRROR_DIR="${2:-}"
      shift 2
      ;;
    --dr-vault-endpoint)
      DR_VAULT_ENDPOINT="${2:-}"
      shift 2
      ;;
    --force)
      FORCE="true"
      shift
      ;;
    --skip-preflight)
      SKIP_PREFLIGHT="true"
      shift
      ;;
    -h|--help)
      sed -n '4,22p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$SITE_DIR" || -z "$HOSPITAL_DOMAIN" || -z "$LAN_IP" ]]; then
  echo "Required flags: --site-dir, --hospital-domain, --lan-ip" >&2
  exit 1
fi

# Validate hospital domain (reject loopback / wildcard / empty)
DOMAIN_LOWER="$(printf '%s' "$HOSPITAL_DOMAIN" | tr '[:upper:]' '[:lower:]')"
if [[ "$DOMAIN_LOWER" == "localhost" || "$DOMAIN_LOWER" == "127.0.0.1" || "$DOMAIN_LOWER" == *"*"* || ! "$DOMAIN_LOWER" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
  echo "Invalid --hospital-domain '$HOSPITAL_DOMAIN': provide a real FQDN or internal domain (e.g. his.hospital.local)." >&2
  exit 1
fi

# Validate IPv4
if [[ ! "$LAN_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "Invalid --lan-ip '$LAN_IP': must be a valid IPv4 address." >&2
  exit 1
fi
IFS='.' read -r -a OCTETS <<<"$LAN_IP"
for octet in "${OCTETS[@]}"; do
  if (( 10#$octet > 255 )); then
    echo "Invalid --lan-ip '$LAN_IP': octet out of range." >&2
    exit 1
  fi
done
if [[ "$LAN_IP" == 127.* || "$LAN_IP" == "0.0.0.0" ]]; then
  echo "Invalid --lan-ip '$LAN_IP': loopback or unspecified address is not permitted." >&2
  exit 1
fi

# Validate pinned image tag
TAG_LOWER="$(printf '%s' "$IMAGE_TAG" | tr '[:upper:]' '[:lower:]')"
if [[ -z "$TAG_LOWER" || "$TAG_LOWER" == "latest" ]]; then
  echo "Invalid --image-tag '$IMAGE_TAG': pin an explicit release tag or sha256 digest (not empty or latest)." >&2
  exit 1
fi

if [[ -z "$HOSPITAL_SLUG" ]]; then
  HOSPITAL_SLUG="$(printf '%s' "$DOMAIN_LOWER" | sed -E 's/^his\.//; s/\.[^.]+$//; s/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-40)"
fi
if [[ ! "$HOSPITAL_SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]]; then
  echo "Invalid --hospital-slug '$HOSPITAL_SLUG': use lowercase letters, digits, hyphens (2-41 chars)." >&2
  exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to generate TLS certificates and secrets." >&2
  exit 1
fi

if [[ -f "$SITE_DIR/.env.production" && "$FORCE" != "true" ]]; then
  echo "Refusing to overwrite existing $SITE_DIR/.env.production (pass --force to regenerate)." >&2
  exit 1
fi

mkdir -p -- "$SITE_DIR/certs" "$SITE_DIR/vault" "$SITE_DIR/secrets" "$SITE_DIR/data/license" "$SITE_DIR/data/keys" "$SITE_DIR/uploads" "$SITE_DIR/backups"
chmod 700 -- "$SITE_DIR" "$SITE_DIR/certs" "$SITE_DIR/vault" "$SITE_DIR/secrets"

SITE_DIR="$(cd -- "$SITE_DIR" && pwd -P)"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/.saraya-site-init.XXXXXXXX")"
cleanup() {
  rm -rf -- "$TMP_DIR"
}
trap cleanup EXIT

rand_hex() {
  local bytes="$1"
  openssl rand -hex "$bytes"
}

if [[ -n "${OPENSSL_CONF:-}" && ! -f "$OPENSSL_CONF" ]]; then
  unset OPENSSL_CONF
fi

cat >"$TMP_DIR/ca.cnf" <<EOF
[ req ]
default_bits       = 4096
distinguished_name = dn
prompt             = no

[ dn ]
CN = Saraya Hospital Internal CA (${DOMAIN_LOWER})
O  = Saraya Medical
EOF

cat >"$TMP_DIR/nginx.cnf" <<EOF
[ req ]
default_bits       = 2048
distinguished_name = dn
prompt             = no

[ dn ]
CN = ${DOMAIN_LOWER}
O  = Saraya Medical Hospital
EOF

cat >"$TMP_DIR/vault.cnf" <<'EOF'
[ req ]
default_bits       = 2048
distinguished_name = dn
prompt             = no

[ dn ]
CN = vault
O  = Saraya Medical Internal Vault
EOF

# 1. Generate Internal Hospital Root CA (10 years)
openssl genrsa -out "$SITE_DIR/certs/ca.key" 4096 2>/dev/null
chmod 600 "$SITE_DIR/certs/ca.key"
openssl req -x509 -new -nodes -config "$TMP_DIR/ca.cnf" -key "$SITE_DIR/certs/ca.key" -sha256 -days 3650 \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$SITE_DIR/certs/ca.crt"
chmod 644 "$SITE_DIR/certs/ca.crt"

# 2. Generate Nginx HTTPS LAN SAN certificate (825 days)
cat >"$TMP_DIR/nginx.ext" <<EOF
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:${DOMAIN_LOWER},IP:${LAN_IP}
EOF
openssl genrsa -out "$SITE_DIR/certs/nginx.key" 2048 2>/dev/null
chmod 600 "$SITE_DIR/certs/nginx.key"
openssl req -new -config "$TMP_DIR/nginx.cnf" -key "$SITE_DIR/certs/nginx.key" \
  -out "$TMP_DIR/nginx.csr"
openssl x509 -req -in "$TMP_DIR/nginx.csr" \
  -CA "$SITE_DIR/certs/ca.crt" -CAkey "$SITE_DIR/certs/ca.key" -CAcreateserial \
  -CAserial "$TMP_DIR/ca.srl" \
  -out "$SITE_DIR/certs/nginx.crt" -days 825 -sha256 \
  -extfile "$TMP_DIR/nginx.ext" 2>/dev/null
chmod 644 "$SITE_DIR/certs/nginx.crt"
# Also provide canonical names expected by production/nginx/nginx.conf
cp -- "$SITE_DIR/certs/nginx.crt" "$SITE_DIR/certs/fullchain.pem"
cp -- "$SITE_DIR/certs/nginx.key" "$SITE_DIR/certs/privkey.pem"
chmod 644 "$SITE_DIR/certs/fullchain.pem"
chmod 600 "$SITE_DIR/certs/privkey.pem"

# 3. Generate Vault TLS SAN certificate (825 days)
cat >"$TMP_DIR/vault.ext" <<EOF
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:vault,DNS:localhost,IP:127.0.0.1
EOF
openssl genrsa -out "$SITE_DIR/certs/vault.key" 2048 2>/dev/null
chmod 600 "$SITE_DIR/certs/vault.key"
openssl req -new -config "$TMP_DIR/vault.cnf" -key "$SITE_DIR/certs/vault.key" \
  -out "$TMP_DIR/vault.csr"
openssl x509 -req -in "$TMP_DIR/vault.csr" \
  -CA "$SITE_DIR/certs/ca.crt" -CAkey "$SITE_DIR/certs/ca.key" -CAcreateserial \
  -CAserial "$TMP_DIR/ca.srl" \
  -out "$SITE_DIR/certs/vault.crt" -days 825 -sha256 \
  -extfile "$TMP_DIR/vault.ext" 2>/dev/null
chmod 644 "$SITE_DIR/certs/vault.crt"

# 4. Vault TLS configuration
cat >"$SITE_DIR/vault/vault-tls.hcl" <<'EOF'
ui            = true
disable_mlock = true
api_addr      = "https://vault:8200"

storage "file" {
  path = "/vault/file"
}

listener "tcp" {
  address       = "0.0.0.0:8200"
  tls_disable   = 0
  tls_cert_file = "/vault/certs/vault.crt"
  tls_key_file  = "/vault/certs/vault.key"
}
EOF
chmod 644 "$SITE_DIR/vault/vault-tls.hcl"

# 5. Compose overlay enabling Vault TLS + Nginx LAN certs + clean bootstrap file
cat >"$SITE_DIR/docker-compose.vault-tls.override.yml" <<'EOF'
# Overlay for docker-compose.production.yml enabling strict Vault TLS,
# internal CA trust in backend, Nginx HTTPS LAN certificates, and clean bootstrap.
#
# Launch command:
#   docker compose --env-file .env.production \
#     -f docker-compose.production.yml \
#     -f docker-compose.vault-tls.override.yml \
#     -f docker-compose.pitr.yml \
#     up -d

services:
  vault:
    environment:
      VAULT_LOCAL_CONFIG: ""
      VAULT_API_ADDR: "https://vault:8200"
    command: ["server", "-config=/vault/config/vault-tls.hcl"]
    volumes:
      - vault_data_v2:/vault/file
      - ./vault/vault-tls.hcl:/vault/config/vault-tls.hcl:ro
      - ./certs/vault.crt:/vault/certs/vault.crt:ro
      - ./certs/vault.key:/vault/certs/vault.key:ro

  backend:
    environment:
      VAULT_ADDR: "https://vault:8200"
      VAULT_CACERT: "/etc/saraya/certs/ca.crt"
      SARAYA_BOOTSTRAP_PASSWORD_FILE: "/run/secrets/bootstrap_admin_password"
    volumes:
      - ./certs/ca.crt:/etc/saraya/certs/ca.crt:ro
      - ./secrets/bootstrap-admin-password:/run/secrets/bootstrap_admin_password:ro

  nginx:
    volumes:
      - ./production/nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./certs/nginx.crt:/etc/nginx/certs/fullchain.pem:ro
      - ./certs/nginx.key:/etc/nginx/certs/privkey.pem:ro
EOF
chmod 644 "$SITE_DIR/docker-compose.vault-tls.override.yml"

# 6. Independent random secrets + hardened .env.production
JWT_SECRET="$(rand_hex 32)"
ENCRYPTION_KEY="$(rand_hex 32)"
ENCRYPTION_SALT="$(rand_hex 24)"
POSTGRES_PASSWORD="$(rand_hex 24)"
REDIS_PASSWORD="$(rand_hex 24)"
GRAFANA_PASSWORD="$(rand_hex 16)"
# Placeholder until replaced with scoped AppRole/runtime token after `vault operator init`
VAULT_TOKEN="$(rand_hex 24)"
BOOTSTRAP_ADMIN_PASSWORD="$(rand_hex 18)"

cat >"$SITE_DIR/secrets/bootstrap-admin-password" <<EOF
${BOOTSTRAP_ADMIN_PASSWORD}
EOF
chmod 600 "$SITE_DIR/secrets/bootstrap-admin-password"

cat >"$SITE_DIR/.env.production" <<EOF
# ============================================================
# Saraya Medical ERP — On-Premise Hospital Production Environment
# Generated by scripts/init-onprem-hospital-site.sh
# NEVER commit this file to git.
# ============================================================

# Release pin (OPS06 — never use :latest)
IMAGE_TAG=${IMAGE_TAG}
GITHUB_REPOSITORY_OWNER=aymanmj

# Runtime mode (OPS07/SEC03/SEC04/OPS08)
NODE_ENV=production
SARAYA_DEPLOYMENT_MODE=production
SARAYA_DOMAIN=${DOMAIN_LOWER}
CORS_ORIGINS=https://${DOMAIN_LOWER},https://${LAN_IP}
COOKIE_SECURE=true
ENABLE_STRICT_CSP=true
DISABLE_THROTTLER=false
RUN_DEMO_SEED=false
ENABLE_DIAGNOSTIC_ENDPOINTS=false
AV_SCANNER_MODE=clamd

# Independent cryptographic secrets (unique per site)
JWT_SECRET=${JWT_SECRET}
ENCRYPTION_KEY=${ENCRYPTION_KEY}
ENCRYPTION_SALT=${ENCRYPTION_SALT}

# Database & Redis
POSTGRES_USER=saraya_prod
POSTGRES_DB=saraya_erp
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
REDIS_PASSWORD=${REDIS_PASSWORD}

# Vault TLS (OPS07) — replace VAULT_TOKEN with scoped token after vault operator init
VAULT_ADDR=https://vault:8200
VAULT_CACERT=/etc/saraya/certs/ca.crt
VAULT_TOKEN=${VAULT_TOKEN}

# Observability & Backup Continuity (OPS09)
GRAFANA_PASSWORD=${GRAFANA_PASSWORD}
OFFSITE_BACKUP_EXPECTED=true
BACKUP_RETENTION_DAYS=30

# Licensing (On-Premise offlineMode: true recommended for LAN hospitals)
LICENSE_PATH=/app/data/license/saraya.lic

# Optional local device allowlists (fill only approved LAN hardware)
# THERMAL_PRINTER_ALLOWLIST=192.168.10.50:9100,192.168.10.51:9100
# SMS_HTTP_ALLOWED_PRIVATE_HOSTS=192.168.10.60

# Optional integrations (leave empty when unused on Day 1)
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_URL=
GEMINI_API_KEY=
TUNNEL_TOKEN=
TAILSCALE_AUTHKEY=
EOF
chmod 600 "$SITE_DIR/.env.production"

# 7. Dual-Target DR Vault tenant template & runner
cat >"$SITE_DIR/dr-tenant.env.template" <<EOF
# Copy to dr-tenant.env (chmod 600) and fill with credentials from:
#   bash scripts/provision-dr-vault-tenant.sh (on Saraya Managed DR Vault server)
TENANT_SLUG=${HOSPITAL_SLUG}
TENANT_ACCESS_KEY=REPLACE_WITH_PROVISIONED_ACCESS_KEY
TENANT_SECRET_KEY=REPLACE_WITH_PROVISIONED_SECRET_KEY
DR_VAULT_ENDPOINT=${DR_VAULT_ENDPOINT}
# CRITICAL: Keep an offline printed/sealed escrow copy of OFFSITE_BACKUP_PASSPHRASE (>=24 chars)
OFFSITE_BACKUP_PASSPHRASE=REPLACE_WITH_UNIQUE_STRONG_PASSPHRASE_24_PLUS_CHARS
LOCAL_MIRROR_DIR=${LOCAL_MIRROR_DIR}
BACKUP_DIR=${SITE_DIR}/backups
EOF
chmod 600 "$SITE_DIR/dr-tenant.env.template"

cat >"$SITE_DIR/run-offsite-sync.sh" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SITE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ ! -f "$SITE_DIR/dr-tenant.env" ]]; then
  echo "Missing $SITE_DIR/dr-tenant.env (copy from dr-tenant.env.template and fill real credentials)." >&2
  exit 1
fi

set -a
source "$SITE_DIR/dr-tenant.env"
set +a

export BACKUP_DIR="${BACKUP_DIR:-$SITE_DIR/backups}"
export LOCAL_MIRROR_DIR="${LOCAL_MIRROR_DIR:-}"
export OFFSITE_TRANSPORT="rclone"
export OFFSITE_RCLONE_REMOTE="drvault:saraya-dr-${TENANT_SLUG}"
export RCLONE_CONFIG_DRVAULT_TYPE="s3"
export RCLONE_CONFIG_DRVAULT_PROVIDER="Minio"
export RCLONE_CONFIG_DRVAULT_ACCESS_KEY_ID="$TENANT_ACCESS_KEY"
export RCLONE_CONFIG_DRVAULT_SECRET_ACCESS_KEY="$TENANT_SECRET_KEY"
export RCLONE_CONFIG_DRVAULT_ENDPOINT="$DR_VAULT_ENDPOINT"
export RCLONE_CONFIG_DRVAULT_NO_CHECK_BUCKET="true"

bash /opt/saraya-erp/scripts/offsite-backup-sync.sh
chown 1000:1000 "$BACKUP_DIR/last-offsite-sync.json" 2>/dev/null || true
chmod 640 "$BACKUP_DIR/last-offsite-sync.json" 2>/dev/null || true
EOF
chmod 700 "$SITE_DIR/run-offsite-sync.sh"

cat >"$SITE_DIR/saraya-offsite-sync.cron" <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
30 2 * * * root ${SITE_DIR}/run-offsite-sync.sh >> /var/log/saraya-offsite-sync.log 2>&1
EOF
chmod 644 "$SITE_DIR/saraya-offsite-sync.cron"

# 7b. Safe outbound upgrade agent configuration template
cat >"$SITE_DIR/upgrade-agent.env.template" <<EOF
# Copy to /opt/saraya-erp/upgrade-agent.env (chmod 600) and fill SARAYA_FLEET_AUTH_TOKEN
# from Control Plane (https://licenses.alsarayatech.ly -> 🔑 رمز الأسطول).
SARAYA_LICENSE_SERVER_URL=https://licenses.alsarayatech.ly
SARAYA_FLEET_AUTH_TOKEN=REPLACE_WITH_TENANT_FLEET_AUTH_TOKEN
DEPLOY_DIR=${SITE_DIR}
ENV_FILE=${SITE_DIR}/.env.production
COMPOSE_FILE=${SITE_DIR}/docker-compose.production.yml
COMPOSE_EXTRA_FILES=${SITE_DIR}/docker-compose.vault-tls.override.yml
MACHINE_ID_FILE=${SITE_DIR}/data/license/machine.id
PUBLIC_KEY_FILE=${SITE_DIR}/data/license/public.key
STATE_DIR=/var/lib/saraya-upgrade-agent
CURRENT_VERSION_FILE=/var/lib/saraya-upgrade-agent/current-version
BACKEND_CONTAINER=saraya_backend
NGINX_CONTAINER=saraya_nginx
HEALTH_TIMEOUT_SEC=120
HEALTH_INTERVAL_SEC=3
AGENT_TZ=Africa/Tripoli
ALLOWED_IMAGE_PREFIX=ghcr.io/aymanmj/saraya-
RELEASE_CHANNEL=stable
EOF
chmod 600 "$SITE_DIR/upgrade-agent.env.template"

# 8. Automatically validate generated .env.production with production-preflight.cjs
if [[ "$SKIP_PREFLIGHT" != "true" ]] && command -v node >/dev/null 2>&1; then
  PREFLIGHT_SCRIPT="$REPO_ROOT/scripts/production-preflight.cjs"
  ENV_FILE_ARG="$SITE_DIR/.env.production"
  if command -v cygpath >/dev/null 2>&1; then
    PREFLIGHT_SCRIPT="$(cygpath -w "$PREFLIGHT_SCRIPT")"
    ENV_FILE_ARG="$(cygpath -w "$ENV_FILE_ARG")"
  fi
  node "$PREFLIGHT_SCRIPT" --env-file "$ENV_FILE_ARG"
fi

echo "ONPREM_SITE_INITIALIZED siteDir=${SITE_DIR} domain=${DOMAIN_LOWER} lanIp=${LAN_IP} imageTag=${IMAGE_TAG} slug=${HOSPITAL_SLUG}"
