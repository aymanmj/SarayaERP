#!/bin/bash
# ============================================
# Saraya ERP - Automatic Update Script (Cron)
# ============================================
# هذا السكربت يُنفذ تلقائياً بواسطة Cron
# الجدولة الافتراضية: 3:00 صباحاً يومياً
#
# التثبيت:
#   sudo cp auto-update.sh /opt/saraya-erp/scripts/
#   sudo chmod +x /opt/saraya-erp/scripts/auto-update.sh
#   echo "0 3 * * * root /opt/saraya-erp/scripts/auto-update.sh" | sudo tee /etc/cron.d/saraya-update
# ============================================

set -eo pipefail

# Configuration
INSTALL_DIR="${INSTALL_DIR:-/opt/saraya-erp}"
LOG_FILE="/var/log/saraya-update.log"
LOCK_FILE="/run/lock/saraya-update.lock"
MAX_LOG_SIZE=10485760  # 10MB

# ============================================
# Functions
# ============================================

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOG_FILE"
}

log_error() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: $1" | tee -a "$LOG_FILE" >&2
}

rotate_log() {
    if [ -f "$LOG_FILE" ] && [ $(stat -f%z "$LOG_FILE" 2>/dev/null || stat -c%s "$LOG_FILE" 2>/dev/null) -gt $MAX_LOG_SIZE ]; then
        mv "$LOG_FILE" "${LOG_FILE}.old"
        log "Log rotated"
    fi
}

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    log_error "Another update is already running."
    exit 1
fi

# Check if install directory exists
if [ ! -d "$INSTALL_DIR" ]; then
    log_error "Install directory not found: $INSTALL_DIR"
    exit 1
fi

cd "$INSTALL_DIR"

# Check if docker-compose file exists
if [ ! -f "docker-compose.production.yml" ]; then
    log_error "docker-compose.production.yml not found"
    exit 1
fi

# ============================================
# Main Update Process
# ============================================

log "=========================================="
log "Starting automatic update..."
log "=========================================="

rotate_log

unset IMAGE_TAG GITHUB_REPOSITORY_OWNER
compose=(docker compose -f docker-compose.production.yml --env-file .env.production)
images=$("${compose[@]}" config --format json | jq -er '.services.backend.image, .services.frontend.image')
mapfile -t image_pair <<< "$images"
backend_image=${image_pair[0]}
frontend_image=${image_pair[1]}
if [[ ! "$backend_image" =~ ^ghcr\.io/[a-zA-Z0-9_-]+/saraya-backend:(sha-[0-9a-f]{7,40}|v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$ ]] ||
   [[ "$frontend_image" != "${backend_image/\/saraya-backend:/\/saraya-frontend:}" ]]; then
    log_error "Set the backend and frontend to the same explicit published Saraya SemVer (vX.Y.Z) or commit SHA (sha-...) tag."
    exit 1
fi

# Step 2: Check for new images
log "Checking for updates..."

# Pull new images
docker pull "$backend_image"
docker pull "$frontend_image"

backend_id=$(docker image inspect --format '{{.Id}}' "$backend_image")
frontend_id=$(docker image inspect --format '{{.Id}}' "$frontend_image")
running_backend=$("${compose[@]}" ps -q backend)
running_frontend=$("${compose[@]}" ps -q frontend)
if [[ -z "$running_backend" || -z "$running_frontend" ]]; then
    log_error "An existing running application is required for a controlled upgrade."
    exit 1
fi
current_backend=$(docker inspect --format '{{.Image}}' "$running_backend")
current_frontend=$(docker inspect --format '{{.Image}}' "$running_frontend")

if [[ "$backend_id" != "$current_backend" || "$frontend_id" != "$current_frontend" ]]; then
    log "Taking a verified backup before updating."
    "${compose[@]}" exec -T backup bash /opt/saraya-erp/scripts/backup.sh
    if ! "${compose[@]}" up -d --pull never --wait --wait-timeout 300 backend frontend; then
        log_error "Release did not become healthy. Review migrations and the verified backup before recovery."
        exit 1
    fi
    if ! "${compose[@]}" restart nginx ||
       ! "${compose[@]}" up -d --pull never --wait --wait-timeout 120 nginx; then
        log_error "The gateway could not reach the updated backend."
        exit 1
    fi
else
    log "The configured release is already running."
fi

# Step 4: Health check
log "Running health check..."

if ! "${compose[@]}" exec -T nginx wget -qO /dev/null http://127.0.0.1/api/health; then
    log_error "The gateway health check failed."
    exit 1
fi
log "Gateway health check passed."
log "Update process completed successfully."
