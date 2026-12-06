#!/bin/bash
# ╔════════════════════════════════════════════════════════════════════════════╗
# ║                    Saraya ERP - Automated Installation Script              ║
# ║                         سكربت التنصيب التلقائي لنظام سرايا                  ║
# ╚════════════════════════════════════════════════════════════════════════════╝
#
# الاستخدام:
#   curl -fsSL https://raw.githubusercontent.com/aymanmj/SarayaERP/main/scripts/install.sh | sudo bash -s -- <full-release-commit>
#   أو
#   sudo ./install.sh <full-release-commit>
#
# ════════════════════════════════════════════════════════════════════════════════

set -e

# ════════════════════════════════════════════════════════════════════════════════
# الألوان والتنسيق
# ════════════════════════════════════════════════════════════════════════════════
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m'
BOLD='\033[1m'

# ════════════════════════════════════════════════════════════════════════════════
# المتغيرات الافتراضية
# ════════════════════════════════════════════════════════════════════════════════
INSTALL_DIR="/opt/saraya-erp"
GITHUB_OWNER="aymanmj"
GITHUB_REPO="SarayaERP"
BRANCH="main"
LOG_FILE="/var/log/saraya-install.log"

# ════════════════════════════════════════════════════════════════════════════════
# الدوال المساعدة
# ════════════════════════════════════════════════════════════════════════════════

print_header() {
    clear
    echo -e "${CYAN}"
    echo "╔════════════════════════════════════════════════════════════════╗"
    echo "║                                                                ║"
    echo "║     ███████╗ █████╗ ██████╗  █████╗ ██╗   ██╗ █████╗          ║"
    echo "║     ██╔════╝██╔══██╗██╔══██╗██╔══██╗╚██╗ ██╔╝██╔══██╗         ║"
    echo "║     ███████╗███████║██████╔╝███████║ ╚████╔╝ ███████║         ║"
    echo "║     ╚════██║██╔══██║██╔══██╗██╔══██║  ╚██╔╝  ██╔══██║         ║"
    echo "║     ███████║██║  ██║██║  ██║██║  ██║   ██║   ██║  ██║         ║"
    echo "║     ╚══════╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═╝         ║"
    echo "║                                                                ║"
    echo "║                    نظام سرايا للإدارة المتكاملة                 ║"
    echo "║                     Automated Installation                     ║"
    echo "║                                                                ║"
    echo "╚════════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"
}

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" >> "$LOG_FILE"
}

print_step() {
    echo -e "\n${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${BOLD}${MAGENTA}  Step $1: $2${NC}"
    echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}\n"
    log "STEP $1: $2"
}

print_status() {
    echo -e "  ${GREEN}✓${NC} $1"
    log "SUCCESS: $1"
}

print_warning() {
    echo -e "  ${YELLOW}⚠${NC} $1"
    log "WARNING: $1"
}

print_error() {
    echo -e "  ${RED}✗${NC} $1"
    log "ERROR: $1"
}

print_info() {
    echo -e "  ${CYAN}ℹ${NC} $1"
}

spinner() {
    local pid=$1
    local delay=0.1
    local spinstr='|/-\'
    while [ "$(ps a | awk '{print $1}' | grep $pid)" ]; do
        local temp=${spinstr#?}
        printf " [%c]  " "$spinstr"
        local spinstr=$temp${spinstr%"$temp"}
        sleep $delay
        printf "\b\b\b\b\b\b"
    done
    printf "    \b\b\b\b"
}

# ════════════════════════════════════════════════════════════════════════════════
# التحقق من المتطلبات
# ════════════════════════════════════════════════════════════════════════════════

check_root() {
    if [ "$EUID" -ne 0 ]; then
        print_error "Must run as root (يجب تشغيل السكربت كـ root)"
        echo -e "  Use: ${YELLOW}sudo ./install.sh${NC}"
        exit 1
    fi
}

check_os() {
    if [ -f /etc/os-release ]; then
        . /etc/os-release
        OS=$ID
        VERSION=$VERSION_ID
    else
        print_error "Unsupported OS"
        exit 1
    fi

    case $OS in
        ubuntu|debian)
            print_status "OS: $PRETTY_NAME"
            ;;
        *)
            print_error "OS $OS not supported. Only Ubuntu/Debian supported"
            exit 1
            ;;
    esac
}

check_resources() {
    # RAM
    TOTAL_RAM=$(free -m | awk '/^Mem:/{print $2}')
    if [ "$TOTAL_RAM" -lt 3500 ]; then
        print_warning "RAM: ${TOTAL_RAM}MB (min 4GB)"
    else
        print_status "RAM: ${TOTAL_RAM}MB OK"
    fi

    # Disk
    AVAILABLE_DISK=$(df -BG / | awk 'NR==2 {print $4}' | tr -d 'G')
    if [ "$AVAILABLE_DISK" -lt 40 ]; then
        print_warning "Disk: ${AVAILABLE_DISK}GB (min 50GB)"
    else
        print_status "Disk: ${AVAILABLE_DISK}GB OK"
    fi

    # CPU
    CPU_CORES=$(nproc)
    print_status "CPU Cores: $CPU_CORES"
}

# ════════════════════════════════════════════════════════════════════════════════
# تثبيت Docker
# ════════════════════════════════════════════════════════════════════════════════

install_docker() {
    if command -v docker &> /dev/null; then
        print_status "Docker already installed: $(docker --version)"
    else
        print_info "Installing Docker..."
        curl -fsSL https://get.docker.com | sh >> "$LOG_FILE" 2>&1
        print_status "Docker installed successfully"
    fi

    # Enable Docker (Try systemctl, fallback to warning)
    if systemctl enable docker >> "$LOG_FILE" 2>&1; then
        print_status "Docker enabled on boot"
    else
        print_warning "Could not enable docker service (systemctl failed or not available)"
    fi
    
    if systemctl start docker >> "$LOG_FILE" 2>&1; then
        print_status "Docker service started"
    else
        print_warning "Could not start docker service via systemctl (check manually)"
    fi

    # Add user to group
    if [ -n "$SUDO_USER" ]; then
        usermod -aG docker "$SUDO_USER" >> "$LOG_FILE" 2>&1 || true
        print_status "Added $SUDO_USER to docker group"
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# تثبيت الأدوات المطلوبة
# ════════════════════════════════════════════════════════════════════════════════

install_dependencies() {
    print_info "Installing required tools..."
    
    # Update package lists
    if ! apt-get update >> "$LOG_FILE" 2>&1; then
        print_warning "apt-get update failed - continuing anyway..."
    fi

    # Install packages
    PACKAGES="curl wget git nano net-tools jq unzip openssl"
    if ! apt-get install -y $PACKAGES >> "$LOG_FILE" 2>&1; then
        print_error "Failed to install dependencies. Check log for details:"
        tail -n 20 "$LOG_FILE"
        exit 1
    fi
    
    print_status "All required tools installed"
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد المجلدات
# ════════════════════════════════════════════════════════════════════════════════

setup_directories() {
    print_info "Setting up directories..."

    mkdir -p "$INSTALL_DIR"/{backups,logs,certs,production/nginx,production/kong,scripts,monitoring/grafana/provisioning/datasources,monitoring/grafana/provisioning/dashboards,monitoring/grafana/dashboards,data/license,data/keys,uploads}
    
    # Fix permissions - run as root
    chmod -R 755 "$INSTALL_DIR"

    # Set ownership for data directories to node user (UID 1000)
    # This fixes the EACCES error for license, uploads, backups, AND vault keys
    chown -R 1000:1000 "$INSTALL_DIR/data/license"
    chown -R 1000:1000 "$INSTALL_DIR/data/keys"
    chown -R 1000:1000 "$INSTALL_DIR/uploads"
    chown -R 1000:1000 "$INSTALL_DIR/backups"
    chmod 775 "$INSTALL_DIR/data/license"
    chmod 775 "$INSTALL_DIR/data/keys"
    chmod 775 "$INSTALL_DIR/uploads"
    chmod 775 "$INSTALL_DIR/backups"
    
    if [ -n "$SUDO_USER" ]; then
        # Keep config files owned by user, but data owned by container user
        chown "$SUDO_USER":"$SUDO_USER" "$INSTALL_DIR"
        chown -R "$SUDO_USER":"$SUDO_USER" "$INSTALL_DIR/production"
        chown -R "$SUDO_USER":"$SUDO_USER" "$INSTALL_DIR/scripts"
    fi

    # Copy public.key if present (handles custom keys)
    if [ -f "public.key" ]; then
        cp public.key "$INSTALL_DIR/data/license/public.key"
        chown 1000:1000 "$INSTALL_DIR/data/license/public.key"
        chmod 644 "$INSTALL_DIR/data/license/public.key"
        print_status "Custom public.key installed"
    fi

    print_status "Directories created in $INSTALL_DIR"
}

# ════════════════════════════════════════════════════════════════════════════════
# تحميل ملفات المشروع
# ════════════════════════════════════════════════════════════════════════════════

download_files() {
    print_info "Downloading project files..."

    cd "$INSTALL_DIR"

    # Build auth header if PAT is available (required for private repos)
    AUTH_HEADER=""
    if [ -n "$GITHUB_PAT" ]; then
        AUTH_HEADER="Authorization: token $GITHUB_PAT"
        print_info "Using authenticated GitHub access (private repo)"
    fi

    # Helper function for authenticated GitHub raw file download
    gh_download() {
        local file_path="$1"
        local output_path="$2"
        local url="https://raw.githubusercontent.com/$GITHUB_OWNER/$GITHUB_REPO/$BRANCH/$file_path"

        if [ -n "$AUTH_HEADER" ]; then
            curl -fsSL -H "$AUTH_HEADER" "$url" -o "$output_path" 2>>"$LOG_FILE"
        else
            curl -fsSL "$url" -o "$output_path" 2>>"$LOG_FILE"
        fi
    }

    # Download docker-compose.production.yml
    gh_download "docker-compose.production.yml" "docker-compose.production.yml"

    # Download .env.example
    gh_download ".env.example" ".env.example"

    # Download .env.template (documented reference for all variables)
    gh_download ".env.template" ".env.template"

    # Download nginx.conf (SSL-enabled)
    gh_download "production/nginx/nginx.conf" "production/nginx/nginx.conf"

    # Download scripts
    gh_download "scripts/update.sh" "scripts/update.sh"
    gh_download "scripts/backup.sh" "scripts/backup.sh"
    gh_download "scripts/setup-ghcr.sh" "scripts/setup-ghcr.sh"
    gh_download "scripts/auto-update.sh" "scripts/auto-update.sh"
    gh_download "scripts/backup-worker.sh" "scripts/backup-worker.sh"
    gh_download "scripts/restore.sh" "scripts/restore.sh"
    gh_download "scripts/verify-backup.sh" "scripts/verify-backup.sh"
    gh_download "scripts/reset.sh" "scripts/reset.sh"
    gh_download "scripts/health-check.sh" "scripts/health-check.sh"
    gh_download "scripts/uninstall.sh" "scripts/uninstall.sh"

    # ✅ [NEW] Offline-First & SSL Scripts
    gh_download "scripts/tunnel-watchdog.sh" "scripts/tunnel-watchdog.sh"
    gh_download "scripts/setup-local-dns.sh" "scripts/setup-local-dns.sh"
    gh_download "scripts/verify-offline.sh" "scripts/verify-offline.sh"
    gh_download "scripts/ssl-certbot-setup.sh" "scripts/ssl-certbot-setup.sh"
    gh_download "scripts/create-desktop-shortcut.ps1" "scripts/create-desktop-shortcut.ps1"

    # ✅ [NEW] dnsmasq config for offline DNS
    mkdir -p production/dnsmasq
    gh_download "production/dnsmasq/dnsmasq.conf" "production/dnsmasq/dnsmasq.conf"

    chmod +x scripts/*.sh

    # ============================================================
    # Download Kong API Gateway Config
    # ============================================================
    print_info "Downloading Kong API Gateway config..."
    
    mkdir -p production/kong
    gh_download "production/kong/kong.yml" "production/kong/kong.yml"

    # ============================================================
    # Download Monitoring files
    # ============================================================
    print_info "Downloading monitoring files..."
    
    # Prometheus configuration
    gh_download "monitoring/prometheus.yml" "monitoring/prometheus.yml"
    
    # Alert rules
    gh_download "monitoring/alert.rules.yml" "monitoring/alert.rules.yml"
    
    # Alertmanager configuration
    gh_download "monitoring/alertmanager.yml" "monitoring/alertmanager.yml"
    
    # Loki (Centralized Logging)
    gh_download "monitoring/loki-config.yml" "monitoring/loki-config.yml"
    
    # Promtail (Log Shipping)
    gh_download "monitoring/promtail-config.yml" "monitoring/promtail-config.yml"
    
    # Tempo (Distributed Tracing)
    gh_download "monitoring/tempo-config.yml" "monitoring/tempo-config.yml"
    
    # OpenTelemetry Collector
    gh_download "monitoring/otel-collector-config.yml" "monitoring/otel-collector-config.yml"
    
    # Grafana datasources
    gh_download "monitoring/grafana/provisioning/datasources/prometheus.yml" \
        "monitoring/grafana/provisioning/datasources/prometheus.yml"
    gh_download "monitoring/grafana/provisioning/datasources/loki_tempo.yml" \
        "monitoring/grafana/provisioning/datasources/loki_tempo.yml"
    
    # Grafana dashboard provisioning
    gh_download "monitoring/grafana/provisioning/dashboards/dashboard.yml" \
        "monitoring/grafana/provisioning/dashboards/dashboard.yml"

    # Grafana dashboard JSON files
    gh_download "monitoring/grafana/dashboards/saraya-main.json" \
        "monitoring/grafana/dashboards/saraya-main.json"
    gh_download "monitoring/grafana/dashboards/saraya-system.json" \
        "monitoring/grafana/dashboards/saraya-system.json"

    # ============================================================
    # Download Frontend Environment Template
    # ============================================================
    print_info "Downloading frontend environment template..."
    
    mkdir -p client
    gh_download "client/.env.example" "client/.env.example"

    print_status "All files downloaded"
}

# ════════════════════════════════════════════════════════════════════════════════
# إنشاء ملف البيئة
# ════════════════════════════════════════════════════════════════════════════════

generate_env_file() {
    print_info "Creating environment file..."

    # ════════════════════════════════════════
    # Auto-generate ALL cryptographic secrets
    # This follows security best practices:
    #   - Each installation gets unique keys
    #   - No default/shared passwords
    #   - Cryptographically random values
    # ════════════════════════════════════════
    POSTGRES_PASSWORD=$(openssl rand -hex 32)
    JWT_SECRET=$(openssl rand -hex 32)
    REDIS_PASSWORD=$(openssl rand -hex 24)
    ENCRYPTION_KEY=$(openssl rand -base64 32)
    ENCRYPTION_SALT=$(openssl rand -hex 32)
    GRAFANA_PASSWORD=$(openssl rand -hex 24)

    # Determine CORS origins based on domain/IP
    SERVER_IP=$(hostname -I | awk '{print $1}')
    if [ -n "$CLIENT_DOMAIN" ]; then
        CORS_VALUE="https://${CLIENT_DOMAIN}"
    else
        CORS_VALUE="https://${SERVER_IP},http://${SERVER_IP}"
    fi

    (umask 077
    set -o noclobber
    cat > "$INSTALL_DIR/.env.production" << EOF
# ════════════════════════════════════════════════════════════════════════════════
# Saraya ERP - Production Environment (Auto-generated)
# ════════════════════════════════════════════════════════════════════════════════
# Generated on: $(date)
# Client: $CLIENT_NAME
# Domain: ${CLIENT_DOMAIN:-N/A}
# Server IP: $SERVER_IP
#
# ⚠️ هذا الملف يحتوي أسرار حقيقية — لا تشاركه أبداً!
# ⚠️ احتفظ بنسخة احتياطية في مكان آمن
# ════════════════════════════════════════════════════════════════════════════════

# ═══════ قاعدة البيانات ═══════
POSTGRES_USER=admin
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
POSTGRES_DB=saraya_erp
DATABASE_URL=postgresql://admin:$POSTGRES_PASSWORD@postgres:5432/saraya_erp?schema=public

# ═══════ المصادقة ═══════
JWT_SECRET=$JWT_SECRET
JWT_EXPIRES_IN=86400s

# ═══════ التشفير (AES-256 — بيانات المرضى) ═══════
# ⚠️ لا تُغيّر ENCRYPTION_KEY أبداً بعد بدء تخزين البيانات!
ENCRYPTION_KEY=$ENCRYPTION_KEY
ENCRYPTION_SALT=$ENCRYPTION_SALT

# ═══════ CORS ═══════
CORS_ORIGINS=$CORS_VALUE

# ═══════ SSL ═══════
SSL_CERT_PATH=./certs

# ═══════ Redis ═══════
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=$REDIS_PASSWORD

# ═══════ التطبيق ═══════
NODE_ENV=production
PORT=3000
BCRYPT_ROUNDS=12
RATE_LIMIT_TTL=1000
RATE_LIMIT_LIMIT=100

# ═══════ الترخيص ═══════
LICENSE_PATH=/app/data/license/saraya.lic

# ═══════ رفع الملفات ═══════
MAX_FILE_SIZE=10485760
UPLOAD_PATH=/app/uploads

# ═══════ البريد الإلكتروني (SMTP) ═══════
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM=noreply@sarayaerp.com

# ═══════ تيليجرام — بوابة المريض ═══════
TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN}
TELEGRAM_BOT_URL=${TELEGRAM_BOT_URL}
TELEGRAM_WEBHOOK_URL=${TELEGRAM_WEBHOOK_URL}

# ═══════ Cloudflare Tunnel ═══════
TUNNEL_TOKEN=$CF_TUNNEL_TOKEN

# ═══════ Tailscale ═══════
TAILSCALE_AUTHKEY=$TAILSCALE_AUTHKEY
TAILSCALE_HOSTNAME=$TAILSCALE_HOSTNAME

# ═══════ GHCR ═══════
GITHUB_REPOSITORY_OWNER=$GITHUB_OWNER
IMAGE_TAG=$RELEASE_TAG

# ═══════ Gemini AI ═══════
GEMINI_API_KEY=$GEMINI_API_KEY

# ═══════ Vault ═══════
VAULT_TOKEN=$VAULT_TOKEN
VAULT_ADDR=${VAULT_ADDR:-http://vault:8200}
VAULT_CACERT=${VAULT_CACERT:-}

# ═══════ المراقبة ═══════
GRAFANA_PASSWORD=$GRAFANA_PASSWORD
ALERT_EMAIL_FROM=alerts@saraya-erp.com
ALERT_EMAIL_TO=
METRICS_ENABLED=true
HEALTH_CHECK_INTERVAL=30000

# ═══════ السجلات ═══════
LOG_LEVEL=info
LOG_FORMAT=json

# ═══════ النسخ الاحتياطي ═══════
BACKUP_SCHEDULE="0 2,14 * * *"
BACKUP_RETENTION_DAYS=30
EOF
    )

    # Create symlink for default .env (important for docker-compose)
    ln -sf .env.production "$INSTALL_DIR/.env"

    print_status ".env.production created with restricted permissions"
    print_warning "Keep a secure backup of .env.production."
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد ملف بيئة الواجهة الأمامية
# ════════════════════════════════════════════════════════════════════════════════

generate_frontend_env() {
    print_info "Configuring frontend environment file..."

    # Get server IP
    SERVER_IP=$(hostname -I | awk '{print $1}')

    # Determine API URL based on domain availability
    if [ -n "$CLIENT_DOMAIN" ]; then
        API_URL="https://${CLIENT_DOMAIN}/api"
        API_BASE_URL="https://${CLIENT_DOMAIN}"
    else
        API_URL="http://${SERVER_IP}:3000"
        API_BASE_URL="http://${SERVER_IP}:3000"
    fi

    # Create client directory if not exists
    mkdir -p "$INSTALL_DIR/client"

    # Copy .env.example to .env.local
    if [ -f "$INSTALL_DIR/client/.env.example" ]; then
        cp "$INSTALL_DIR/client/.env.example" "$INSTALL_DIR/client/.env.local"
        
        # Replace placeholders with actual values
        sed -i "s|YOUR_SERVER_IP|$SERVER_IP|g" "$INSTALL_DIR/client/.env.local"
        if [ -n "$CLIENT_DOMAIN" ]; then
            sed -i "s|http://$SERVER_IP:3000|$API_URL|g" "$INSTALL_DIR/client/.env.local"
        fi
        
        print_status "Frontend .env.local created (API: $API_BASE_URL)"
    else
        # Create minimal .env.local if template not found
        cat > "$INSTALL_DIR/client/.env.local" <<EOF
# Saraya ERP - Frontend Environment (Auto-generated)
VITE_API_URL=$API_URL
VITE_API_BASE_URL=$API_BASE_URL
VITE_APP_NAME=Saraya ERP
VITE_APP_VERSION=1.0.1
VITE_ENABLE_NOTIFICATIONS=true
VITE_DEBUG_MODE=false
EOF
        print_status "Frontend .env.local created (API: $API_BASE_URL)"
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد شهادات SSL
# ════════════════════════════════════════════════════════════════════════════════

setup_ssl_certificates() {
    print_info "Setting up SSL certificates for HTTPS..."

    CERTS_DIR="$INSTALL_DIR/certs"
    mkdir -p "$CERTS_DIR"

    # Check if certificates already exist
    if [ -f "$CERTS_DIR/fullchain.pem" ] && [ -f "$CERTS_DIR/privkey.pem" ]; then
        print_status "SSL certificates already exist in $CERTS_DIR"
        return
    fi

    echo ""
    echo -e "  ${BOLD}${CYAN}SSL Certificate Options:${NC}"
    echo ""
    echo -e "  ${YELLOW}1)${NC} Import existing certificates (Cloudflare Origin, Let's Encrypt, etc.)"
    echo -e "  ${YELLOW}2)${NC} Generate self-signed certificate (for internal/LAN use)"
    echo -e "  ${YELLOW}3)${NC} Issue Let's Encrypt certificate via Cloudflare DNS (recommended)"
    echo -e "  ${YELLOW}4)${NC} Skip (configure later)"
    echo ""
    read -p "  Choose option [1-4]: " SSL_OPTION < /dev/tty

    case $SSL_OPTION in
        1)
            echo ""
            read -p "  Path to fullchain.pem (certificate): " CERT_PATH < /dev/tty
            read -p "  Path to privkey.pem (private key): " KEY_PATH < /dev/tty

            if [ -f "$CERT_PATH" ] && [ -f "$KEY_PATH" ]; then
                cp "$CERT_PATH" "$CERTS_DIR/fullchain.pem"
                cp "$KEY_PATH" "$CERTS_DIR/privkey.pem"
                chmod 600 "$CERTS_DIR/privkey.pem"
                chmod 644 "$CERTS_DIR/fullchain.pem"
                print_status "SSL certificates imported successfully"
            else
                print_error "Certificate files not found!"
                print_warning "Falling back to self-signed certificate..."
                generate_self_signed_cert
            fi
            ;;
        2)
            generate_self_signed_cert
            ;;
        3)
            setup_letsencrypt_ssl
            ;;
        4)
            print_warning "SSL skipped - HTTPS will not work until certificates are added"
            print_info "To add later: place fullchain.pem and privkey.pem in $CERTS_DIR"
            ;;
        *)
            print_info "No option selected - generating self-signed certificate..."
            generate_self_signed_cert
            ;;
    esac
}

generate_self_signed_cert() {
    CERTS_DIR="$INSTALL_DIR/certs"
    CERT_CN="${CLIENT_DOMAIN:-saraya-erp}"

    print_info "Generating self-signed certificate for: $CERT_CN"

    openssl req -x509 -nodes -days 3650 \
        -newkey rsa:2048 \
        -keyout "$CERTS_DIR/privkey.pem" \
        -out "$CERTS_DIR/fullchain.pem" \
        -subj "/CN=$CERT_CN/O=Saraya ERP/C=LY" \
        >> "$LOG_FILE" 2>&1

    chmod 600 "$CERTS_DIR/privkey.pem"
    chmod 644 "$CERTS_DIR/fullchain.pem"

    print_status "Self-signed SSL certificate generated (valid for 10 years)"
    print_warning "Browsers will show a security warning - this is normal for self-signed certs"
}

setup_letsencrypt_ssl() {
    echo ""
    echo -e "  ${BOLD}${CYAN}Let's Encrypt via Cloudflare DNS-01 Challenge${NC}"
    echo -e "  ${CYAN}──────────────────────────────────────────────${NC}"
    echo ""
    echo -e "  ${YELLOW}You need a Cloudflare API Token with Zone:DNS:Edit permission.${NC}"
    echo "  Create one at: https://dash.cloudflare.com/profile/api-tokens"
    echo ""
    read -p "  Enter Cloudflare API Token: " CF_API_TOKEN < /dev/tty

    if [ -z "$CF_API_TOKEN" ]; then
        print_warning "No token provided — falling back to self-signed certificate"
        generate_self_signed_cert
        return
    fi

    DOMAIN="${CLIENT_DOMAIN:-saraya-erp.local}"
    export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN"

    print_info "Issuing Let's Encrypt certificate for: $DOMAIN"
    cd "$INSTALL_DIR"
    bash scripts/ssl-certbot-setup.sh issue "$DOMAIN"

    if [ $? -eq 0 ]; then
        USE_LETSENCRYPT=true
        print_status "Let's Encrypt certificate issued successfully!"
    else
        print_error "Let's Encrypt failed — falling back to self-signed certificate"
        generate_self_signed_cert
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد DNS المحلي (Offline-First)
# ════════════════════════════════════════════════════════════════════════════════

setup_local_dns() {
    if [ -z "$CLIENT_DOMAIN" ]; then
        print_info "No domain configured — skipping local DNS setup"
        return
    fi

    print_info "Configuring local DNS for offline access..."
    cd "$INSTALL_DIR"
    bash scripts/setup-local-dns.sh "$CLIENT_DOMAIN"
    print_status "Local DNS configured for: $CLIENT_DOMAIN"
    print_info "Add server IP as primary DNS in your router's DHCP settings"

    # ────────────────────────────────────────────
    # 🌐 OFFLINE-FIX: Docker Daemon DNS Configuration
    # ────────────────────────────────────────────
    # يجعل Docker يستخدم DNS المحلي بدلاً من DNS الخارجي
    # هذا يمنع تعليق حل أسماء الحاويات عند انقطاع الإنترنت
    print_info "Configuring Docker daemon DNS..."
    SERVER_IP=$(hostname -I | awk '{print $1}')
    
    DAEMON_JSON="/etc/docker/daemon.json"
    if [ -f "$DAEMON_JSON" ]; then
        # إذا الملف موجود، أضف DNS بدون مسح الإعدادات الأخرى
        if command -v jq &>/dev/null; then
            cp "$DAEMON_JSON" "${DAEMON_JSON}.bak"
            jq --arg ip "$SERVER_IP" '. + {"dns": [$ip, "1.1.1.1"], "dns-opts": ["timeout:2", "attempts:1"]}' "$DAEMON_JSON" > "${DAEMON_JSON}.tmp"
            mv "${DAEMON_JSON}.tmp" "$DAEMON_JSON"
        else
            # بدون jq، أعد كتابة الملف
            cat > "$DAEMON_JSON" <<DEOF
{
    "dns": ["${SERVER_IP}", "1.1.1.1"],
    "dns-opts": ["timeout:2", "attempts:1"],
    "ip6tables": false,
    "ipv6": false
}
DEOF
        fi
    else
        cat > "$DAEMON_JSON" <<DEOF
{
    "dns": ["${SERVER_IP}", "1.1.1.1"],
    "dns-opts": ["timeout:2", "attempts:1"],
    "ip6tables": false,
    "ipv6": false
}
DEOF
    fi

    # إعادة تشغيل Docker لتطبيق إعدادات DNS
    systemctl restart docker >> "$LOG_FILE" 2>&1 || print_warning "Could not restart Docker daemon"
    print_status "Docker daemon DNS configured (primary: ${SERVER_IP}, fallback: 1.1.1.1)"
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد GHCR
# ════════════════════════════════════════════════════════════════════════════════

setup_ghcr() {
    echo ""
    print_info "To pull Docker images, you need a GitHub Personal Access Token"
    echo ""
    echo -e "  ${YELLOW}To get a Token:${NC}"
    echo "  1. Open: https://github.com/settings/tokens"
    echo "  2. Click 'Generate new token (classic)'"
    echo "  3. Select scope: read:packages"
    echo "  4. Copy the Token"
    echo ""

    read -p "  Enter GitHub Username: " GITHUB_USER < /dev/tty || true
    echo -e "  (You can paste your PAT securely below)"
    read -p "  Enter GitHub PAT: " GITHUB_PAT < /dev/tty || true
    echo ""

    if [ -z "$GITHUB_USER" ] || [ -z "$GITHUB_PAT" ]; then
        print_warning "Skipped GHCR setup - attempting public access or local build"
        return
    fi

    echo "$GITHUB_PAT" | docker login ghcr.io -u "$GITHUB_USER" --password-stdin >> "$LOG_FILE" 2>&1

    if [ $? -eq 0 ]; then
        print_status "Successfully logged in to GHCR"

        # Copy credentials for root controlled upgrades (sudo ./scripts/upgrade-release.sh)
        if [ -n "$SUDO_USER" ]; then
            USER_HOME=$(eval echo ~$SUDO_USER)
            if [ -f "$USER_HOME/.docker/config.json" ]; then
                mkdir -p /root/.docker
                cp "$USER_HOME/.docker/config.json" /root/.docker/config.json
                chmod 600 /root/.docker/config.json
                print_status "Root Docker credentials configured for controlled upgrades"
            fi
        fi
    else
        print_error "Login failed - check Username and PAT"
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# جمع معلومات العميل
# ════════════════════════════════════════════════════════════════════════════════

collect_client_info() {
    echo ""
    echo -e "${BOLD}${CYAN}  Client Information${NC}"
    echo -e "${CYAN}  ─────────────────${NC}"
    echo ""

    read -p "  Organization name (English, no spaces): " CLIENT_NAME < /dev/tty
    CLIENT_NAME=${CLIENT_NAME:-saraya-client}
    CLIENT_NAME=$(echo "$CLIENT_NAME" | tr ' ' '-' | tr '[:upper:]' '[:lower:]')

    TAILSCALE_HOSTNAME="saraya-${CLIENT_NAME}"
    print_status "Tailscale hostname: $TAILSCALE_HOSTNAME"

    echo ""
    echo -e "  ${YELLOW}Domain name (optional - for HTTPS):${NC}"
    echo "  Example: rehab.alsarayatech.ly"
    echo ""
    read -p "  Enter domain (or press Enter for IP-only access): " CLIENT_DOMAIN < /dev/tty
    
    if [ -n "$CLIENT_DOMAIN" ]; then
        print_status "Domain: $CLIENT_DOMAIN"
    else
        print_info "No domain - system will be accessed via IP"
    fi

    # ─── Cloudflare Tunnel Setup ───
    echo ""
    echo -e "  ${BOLD}${CYAN}Cloudflare Tunnel Setup${NC}"
    echo -e "  ${CYAN}─────────────────────${NC}"
    echo ""
    echo -e "  ${YELLOW}Steps to create a tunnel for this client:${NC}"
    echo "  1. Go to: https://one.dash.cloudflare.com → Zero Trust → Networks → Tunnels"
    echo "  2. Click 'Create a tunnel'"
    echo "  3. Name it: saraya-${CLIENT_NAME}"
    echo "  4. Copy the TUNNEL_TOKEN from the install command"
    echo "  5. In 'Public Hostname' tab, add:"
    if [ -n "$CLIENT_DOMAIN" ]; then
        echo -e "     Subdomain: ${GREEN}${CLIENT_DOMAIN}${NC}"
    else
        echo -e "     Subdomain: ${GREEN}${CLIENT_NAME}.alsarayatech.ly${NC}"
    fi
    echo "     Service: https://nginx:443"
    echo "     TLS setting: enable 'No TLS Verify' if the origin certificate is self-signed"
    echo ""
    read -p "  Paste the Tunnel Token (or press Enter to skip): " CF_TUNNEL_TOKEN < /dev/tty
    
    if [ -n "$CF_TUNNEL_TOKEN" ]; then
        print_status "Cloudflare Tunnel Token saved"
    else
        print_warning "Cloudflare Tunnel skipped - add TUNNEL_TOKEN to .env.production later"
    fi

    # ─── Tailscale Setup ───
    echo ""
    echo -e "  ${YELLOW}Tailscale Auth Key (optional - for remote access):${NC}"
    echo "  Get it from: https://login.tailscale.com/admin/settings/keys"
    echo ""
    read -p "  Enter Tailscale Auth Key (or press Enter to skip): " TAILSCALE_AUTHKEY < /dev/tty
    
    if [ -z "$TAILSCALE_AUTHKEY" ]; then
        print_warning "Tailscale skipped - you can add it later"
    else
        print_status "Tailscale key added"
    fi

    # ─── Gemini AI Setup ───
    echo ""
    echo -e "  ${BOLD}${CYAN}Gemini AI Setup (Clinical AI Assistant)${NC}"
    echo -e "  ${CYAN}────────────────────────────────────────${NC}"
    echo ""
    echo -e "  ${YELLOW}Gemini API Key is used for the AI Clinical Coding Assistant.${NC}"
    echo "  Get it from: https://aistudio.google.com/apikey"
    echo ""
    read -p "  Enter Gemini API Key (or press Enter to skip): " GEMINI_API_KEY < /dev/tty
    
    if [ -n "$GEMINI_API_KEY" ]; then
        print_status "Gemini API Key saved"
    else
        print_warning "Gemini AI skipped - add GEMINI_API_KEY to .env.production later"
    fi

    # ─── Telegram Bot Setup (Patient Portal) ───
    echo ""
    echo -e "  ${BOLD}${CYAN}Telegram Bot Setup (Patient Portal OTP)${NC}"
    echo -e "  ${CYAN}────────────────────────────────────────${NC}"
    echo ""
    echo -e "  ${YELLOW}Telegram Bot is used to send OTP codes to patients.${NC}"
    echo "  To create a bot:"
    echo "  1. Open Telegram and search for @BotFather"
    echo "  2. Send /newbot and follow the instructions"
    echo "  3. Copy the Bot Token (e.g. 123456:ABC-DEF...)"
    echo ""
    read -p "  Enter Telegram Bot Token (or press Enter to skip): " TELEGRAM_BOT_TOKEN < /dev/tty
    
    if [ -n "$TELEGRAM_BOT_TOKEN" ]; then
        print_status "Telegram Bot Token saved"
        
        # Auto-calculate Webhook URL from domain
        if [ -n "$CLIENT_DOMAIN" ]; then
            TELEGRAM_WEBHOOK_URL="https://${CLIENT_DOMAIN}/api"
            print_status "Telegram Webhook URL: $TELEGRAM_WEBHOOK_URL (auto-configured)"
        else
            echo ""
            echo -e "  ${YELLOW}Webhook URL (required for receiving Telegram messages):${NC}"
            echo "  Example: https://your-domain.com/api"
            echo ""
            read -p "  Enter Webhook URL (or press Enter to configure later): " TELEGRAM_WEBHOOK_URL < /dev/tty
            if [ -n "$TELEGRAM_WEBHOOK_URL" ]; then
                print_status "Telegram Webhook URL saved"
            else
                print_warning "Webhook URL not set — Telegram will only work for outgoing messages"
            fi
        fi

        echo ""
        read -p "  Telegram Bot URL (default: https://t.me/SarayaMedBot): " TELEGRAM_BOT_URL_INPUT < /dev/tty
        TELEGRAM_BOT_URL=${TELEGRAM_BOT_URL_INPUT:-https://t.me/SarayaMedBot}
    else
        TELEGRAM_BOT_TOKEN=""
        TELEGRAM_WEBHOOK_URL=""
        TELEGRAM_BOT_URL="https://t.me/SarayaMedBot"
        print_warning "Telegram Bot skipped — Patient Portal OTP via Telegram will be disabled"
        print_info "To configure later: set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_URL in .env"
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# تنظيف الحاويات القديمة (لتجنب التعارض)
# ════════════════════════════════════════════════════════════════════════════════

require_unused_install_directory() {
    if [[ -L "$INSTALL_DIR" || ( -e "$INSTALL_DIR" && ! -d "$INSTALL_DIR" ) ]]; then
        print_error "Installation path is not a safe directory: $INSTALL_DIR"
        return 1
    fi
    [[ -d "$INSTALL_DIR" ]] || return 0

    local existing
    existing=$(find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 -print -quit) || return 1
    if [[ -n "$existing" ]]; then
        print_error "Installation directory already contains files: $INSTALL_DIR"
        return 1
    fi
}

require_unused_docker_storage() {
    local containers volumes
    containers=$(docker ps -a --format '{{.Names}}') || return 1
    volumes=$(docker volume ls --format '{{.Name}}') || return 1

    if grep -Eq '^saraya[-_]' <<< "$containers" ||
        grep -Eq '(^|_)saraya[-_]' <<< "$volumes"; then
        print_error "Existing Saraya Docker resources detected. Review the installation and use a controlled upgrade."
        return 1
    fi
}

select_install_release() {
    local commit=${1:-${SARAYA_RELEASE_COMMIT:-}}
    if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
        print_error 'Provide the full Git commit SHA of a published Saraya release.'
        return 1
    fi
    BRANCH=$commit
    RELEASE_TAG="sha-$commit"
}

pull_and_start() {
    cd "$INSTALL_DIR"

    # 🌐 OFFLINE-FIX: إجبار Docker على استخدام IPv4 فقط
    # بعض الشبكات لا تدعم IPv6 مما يسبب فشل سحب الصور
    export DOCKER_OPTS="--ipv6=false"
    
    print_info "Pulling Docker images (with retry)..."
    local PULL_SUCCESS=false
    for attempt in 1 2 3; do
        if docker compose -f docker-compose.production.yml --env-file .env.production pull >> "$LOG_FILE" 2>&1; then
            PULL_SUCCESS=true
            break
        fi
        if [ $attempt -lt 3 ]; then
            print_warning "Pull attempt $attempt failed — retrying in 10s..."
            sleep 10
        fi
    done
    
    if [ "$PULL_SUCCESS" = false ]; then
        print_error "Image pull failed for the selected release."
        return 1
    fi
    print_status "Images pulled"

    print_info "Starting core services and waiting for health checks..."
    if ! docker compose -f docker-compose.production.yml --env-file .env.production up -d \
        --pull never --wait --wait-timeout 300 backend frontend nginx backup >> "$LOG_FILE" 2>&1; then
        print_error "Core services failed to start or become healthy. Review $LOG_FILE."
        return 1
    fi

    # Start Local DNS (Offline-First)
    if [ -n "$CLIENT_DOMAIN" ]; then
        print_info "Starting local DNS..."
        docker compose -f docker-compose.production.yml --env-file .env.production up -d local-dns >> "$LOG_FILE" 2>&1 || true
        print_status "Local DNS started (offline domain resolution)"
    fi

    # Start optional services (portainer and kong)
    docker compose -f docker-compose.production.yml --env-file .env.production up -d portainer >> "$LOG_FILE" 2>&1 || true
    docker compose -f docker-compose.production.yml --env-file .env.production up -d kong >> "$LOG_FILE" 2>&1 || true

    # Start Monitoring Stack
    print_info "Starting monitoring stack..."
    docker compose -f docker-compose.production.yml --env-file .env.production up -d \
        node-exporter postgres-exporter redis-exporter \
        prometheus grafana alertmanager \
        loki promtail tempo otel-collector >> "$LOG_FILE" 2>&1 || true
    print_status "Monitoring stack started"

    # Start Cloudflare Tunnel ONLY if token was provided
    if [ -n "$CF_TUNNEL_TOKEN" ]; then
        print_info "Starting Cloudflare Tunnel..."
        docker compose -f docker-compose.production.yml --env-file .env.production up -d tunnel >> "$LOG_FILE" 2>&1 || true
        print_status "Cloudflare Tunnel started"
    else
        print_warning "Cloudflare Tunnel skipped (no token provided)"
    fi

    # Start Tailscale ONLY if auth key was provided
    if [ -n "$TAILSCALE_AUTHKEY" ]; then
        print_info "Starting Tailscale..."
        docker compose -f docker-compose.production.yml --env-file .env.production up -d tailscale >> "$LOG_FILE" 2>&1 || true
        print_status "Tailscale started"
    else
        print_warning "Tailscale skipped (no auth key provided)"
    fi
    
    print_status "All services started"

    # Health check
    print_info "Checking service status..."
    sleep 5
    
    if docker ps --format "{{.Names}}" | grep -q "saraya_backend"; then
        print_status "Backend is running OK"
    else
        print_warning "Backend may need more time to start (or check logs)"
    fi
    
    if docker ps --format "{{.Names}}" | grep -q "saraya_nginx"; then
        print_status "Nginx is running OK"
    else
        print_warning "Nginx may need more time to start (or check logs)"
    fi
}

# ════════════════════════════════════════════════════════════════════════════════
# إنشاء خدمة systemd
# ════════════════════════════════════════════════════════════════════════════════

create_systemd_service() {
    cat > /etc/systemd/system/saraya-erp.service << EOF
[Unit]
Description=Saraya ERP System
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$INSTALL_DIR
ExecStart=/usr/bin/docker compose -f docker-compose.production.yml --env-file .env.production up -d
ExecStop=/usr/bin/docker compose -f docker-compose.production.yml --env-file .env.production down
TimeoutStartSec=0

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl enable saraya-erp.service >> "$LOG_FILE" 2>&1
    print_status "systemd service created for auto-start"
}

# ════════════════════════════════════════════════════════════════════════════════
# إعداد التحديث التلقائي (Cron)
# ════════════════════════════════════════════════════════════════════════════════

setup_cron_jobs() {
    print_info "Setting up scheduled backups..."

    # Create cron job for daily backup at 2 AM
    cat > /etc/cron.d/saraya-backup << EOF
# Saraya ERP - Automatic Backup
# Runs daily at 2:00 AM (before update)
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

0 2 * * * root docker compose --project-directory "$INSTALL_DIR" -f "$INSTALL_DIR/docker-compose.production.yml" --env-file "$INSTALL_DIR/.env.production" exec -T backup bash /opt/saraya-erp/scripts/backup.sh >> /var/log/saraya-backup.log 2>&1
EOF

    chmod 644 /etc/cron.d/saraya-backup

    # ✅ [NEW] Tunnel Watchdog — every 5 minutes
    cat > /etc/cron.d/saraya-tunnel-watchdog << EOF
# Saraya ERP - Tunnel Watchdog (auto-restart zombie tunnels)
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

*/5 * * * * root $INSTALL_DIR/scripts/tunnel-watchdog.sh >> /var/log/saraya-tunnel-watchdog.log 2>&1
EOF
    chmod 644 /etc/cron.d/saraya-tunnel-watchdog

    # ✅ [NEW] SSL Certificate Renewal — every 12 hours
    if [ -d "$INSTALL_DIR/certbot" ] || [ "${USE_LETSENCRYPT:-false}" = true ]; then
        cat > /etc/cron.d/saraya-ssl-renew << EOF
# Saraya ERP - SSL Certificate Auto-Renewal
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

0 */12 * * * root cd $INSTALL_DIR && ./scripts/ssl-certbot-setup.sh renew >> /var/log/saraya-ssl-renew.log 2>&1
EOF
        chmod 644 /etc/cron.d/saraya-ssl-renew
        print_status "SSL auto-renewal configured (every 12 hours)"
    fi
    
    print_status "Auto-update configured (daily at 3:00 AM)"
    print_status "Auto-backup configured (daily at 2:00 AM)"
    print_status "Tunnel watchdog configured (every 5 minutes)"
}

# ════════════════════════════════════════════════════════════════════════════════
# عرض الملخص النهائي
# ════════════════════════════════════════════════════════════════════════════════

show_summary() {
    # Get server IP
    SERVER_IP=$(hostname -I | awk '{print $1}')

    echo ""
    echo -e "${GREEN}+================================================================+${NC}"
    echo -e "${GREEN}|                                                                |${NC}"
    echo -e "${GREEN}|            SUCCESS: Saraya ERP Installed!                      |${NC}"
    echo -e "${GREEN}|                                                                |${NC}"
    echo -e "${GREEN}+================================================================+${NC}"
    echo ""
    echo -e "${BOLD}  Access Information:${NC}"
    echo -e "  -----------------------------------------------------------------"
    echo ""
    if [ -n "$CLIENT_DOMAIN" ]; then
        echo -e "  ${CYAN}Web App:${NC}         https://$CLIENT_DOMAIN"
    else
        echo -e "  ${CYAN}Web App:${NC}         https://$SERVER_IP"
    fi
    echo -e "  ${CYAN}Portainer:${NC}       http://$SERVER_IP:9000"
    echo -e "  ${CYAN}Grafana:${NC}         http://$SERVER_IP:3001"
    echo ""
    echo -e "  ${BOLD}Useful Commands:${NC}"
    echo -e "  -----------------------------------------------------------------"
    echo ""
    echo -e "  ${YELLOW}# Check service status${NC}"
    echo -e "  cd $INSTALL_DIR && docker compose -f docker-compose.production.yml ps"
    echo ""
    echo -e "  ${YELLOW}# View logs${NC}"
    echo -e "  cd $INSTALL_DIR && docker compose -f docker-compose.production.yml logs -f"
    echo ""
    echo -e "  ${YELLOW}# Update system${NC}"
    echo -e "  cd $INSTALL_DIR && ./scripts/update.sh"
    echo ""
    echo -e "  ${YELLOW}# Stop/Start system${NC}"
    echo -e "  sudo systemctl stop saraya-erp"
    echo -e "  sudo systemctl start saraya-erp"
    echo ""
    echo -e "  ${BOLD}Important Files:${NC}"
    echo -e "  -----------------------------------------------------------------"
    echo -e "  Install Directory:  $INSTALL_DIR"
    echo -e "  Config File:        $INSTALL_DIR/.env.production"
    echo -e "  SSL Certificates:   $INSTALL_DIR/certs/"
    echo -e "  Install Log:        $LOG_FILE"
    echo ""
    echo -e "  ${BOLD}Offline-First Features:${NC}"
    echo -e "  -----------------------------------------------------------------"
    if [ -n "$CLIENT_DOMAIN" ]; then
        echo -e "  Local DNS:          ✅ Enabled (${CLIENT_DOMAIN} → Server IP)"
    else
        echo -e "  Local DNS:          ⚠️  Not configured (no domain)"
    fi
    echo -e "  Tunnel Watchdog:    ✅ Cron every 5 min"
    if [ "${USE_LETSENCRYPT:-false}" = true ]; then
        echo -e "  SSL Renewal:        ✅ Auto-renew every 12 hours"
    fi
    echo -e "  PWA:                ✅ Offline caching enabled"
    echo -e "  Outbound Queue:     ✅ BullMQ (auto-retry on reconnect)"
    echo ""

    if [ -n "$TAILSCALE_HOSTNAME" ] && [ -n "$TAILSCALE_AUTHKEY" ]; then
        echo -e "  ${BOLD}Remote Access (Tailscale):${NC}"
        echo -e "  -----------------------------------------------------------------"
        echo -e "  Hostname: $TAILSCALE_HOSTNAME"
        echo -e "  NOTE: Enable Subnet Routes in Tailscale Admin Console"
        echo ""
    fi

    echo -e "  ${RED}IMPORTANT: Keep a backup of .env.production file!${NC}"
    echo -e "  ${RED}IMPORTANT: ENCRYPTION_KEY must NEVER be changed after installation!${NC}"
    echo ""
}

# ════════════════════════════════════════════════════════════════════════════════
# البرنامج الرئيسي
# ════════════════════════════════════════════════════════════════════════════════

main() {
    check_root
    select_install_release "${1:-}"
    exec 9>/run/lock/saraya-install.lock
    if ! flock -n 9; then
        print_error 'Another Saraya installation is running.'
        return 1
    fi
    require_unused_install_directory
    if command -v docker >/dev/null 2>&1; then
        require_unused_docker_storage
    fi
    if [[ -z "${VAULT_TOKEN:-}" ]]; then
        read -r -s -p 'Vault token for this installation: ' VAULT_TOKEN </dev/tty
        echo
    fi
    if [[ ! "$VAULT_TOKEN" =~ ^[a-zA-Z0-9._-]{16,}$ ]]; then
        print_error 'Provide a valid token for the configured Vault.'
        return 1
    fi

    # إنشاء ملف السجل
    mkdir -p "$(dirname "$LOG_FILE")"
    touch "$LOG_FILE"

    print_header
    log "Starting Saraya ERP Installation"

    # Step 1: Check requirements
    print_step "1" "Checking Requirements"
    check_os
    check_resources

    # Step 2: Collect client info
    print_step "2" "Client Information"
    collect_client_info

    # Step 3: Install dependencies
    print_step "3" "Installing Dependencies"
    install_dependencies
    install_docker
    require_unused_docker_storage

    # Step 4: Setup GHCR (BEFORE download - PAT needed for private repo)
    print_step "4" "GitHub Container Registry Setup"
    setup_ghcr

    # Step 5: Setup directories and download files
    print_step "5" "Setting Up Directories & Downloading Files"
    require_unused_install_directory
    setup_directories
    download_files

    # Step 6: Create environment file
    print_step "6" "Creating Environment Files"
    generate_env_file
    generate_frontend_env
    bootstrap_file="$INSTALL_DIR/data/keys/bootstrap-admin-password"
    (umask 077; set -o noclobber; openssl rand -hex 24 > "$bootstrap_file")
    chmod 400 "$bootstrap_file"
    chown 1000:1000 "$bootstrap_file"
    print_info "The first administrator credential is in $bootstrap_file."

    # Step 6.5: Setup SSL Certificates
    print_step "6.5" "SSL Certificate Setup"
    setup_ssl_certificates

    # Step 6.6: Setup Local DNS (Offline-First)
    print_step "6.6" "Local DNS Setup (Offline-First)"
    setup_local_dns

    # Step 7: License file
    print_step "7" "License File"
    
    echo ""
    echo -e "  ${YELLOW}Do you have a license file (saraya.lic)?${NC}"
    read -p "  Enter full path to license file (or press Enter to skip): " LICENSE_INPUT_PATH < /dev/tty
    
    HAS_LICENSE=false
    if [ -n "$LICENSE_INPUT_PATH" ] && [ -f "$LICENSE_INPUT_PATH" ]; then
        cp "$LICENSE_INPUT_PATH" "$INSTALL_DIR/saraya.lic.tmp"
        HAS_LICENSE=true
        print_status "License file staged for installation"
    else
        print_warning "License file skipped - system will run in activation mode"
    fi

    # Step 8: Pull and start
    print_step "8" "Starting System"
    pull_and_start

    # Inject license if provided
    if [ "$HAS_LICENSE" = true ]; then
        print_info "Injecting license into backend container..."
        # Wait a moment for container availability
        sleep 5
        
        # Ensure target directory exists
        docker exec saraya_backend mkdir -p /app/data/license >> "$LOG_FILE" 2>&1 || true

        if docker cp "$INSTALL_DIR/saraya.lic.tmp" saraya_backend:/app/data/license/saraya.lic; then
            print_status "License installed successfully"
            rm -f "$INSTALL_DIR/saraya.lic.tmp"
            
            # Restart backend to pick up the license immediately
            print_info "Restarting backend to apply license..."
            docker restart saraya_backend >> "$LOG_FILE" 2>&1
        else
            print_error "Failed to inject license. You may need to upload it manually."
            # Don't exit, just continue
        fi
    fi

    # Step 9: Create systemd service
    print_step "9" "Auto-Start Setup"
    create_systemd_service

    # Step 10: Schedule backups
    print_step "10" "Scheduled Backup Setup"
    setup_cron_jobs

    # Show summary
    show_summary

    log "Installation completed successfully"
}

# تشغيل البرنامج
if [[ -z "${BASH_SOURCE[0]:-}" || "${BASH_SOURCE[0]}" == "$0" ]]; then
    main "$@"
fi
