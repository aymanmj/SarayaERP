#!/bin/bash
# ============================================
# Saraya ERP - Database Restore Script
# يقبل المسار الكامل لملف النسخة أو اسم الملف فقط
# ============================================

set -eo pipefail

# Configuration
DEFAULT_BACKUP_DIR="/backups"

log() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1"
}

log_error() {
    log "ERROR: $1" >&2
}

# Check arguments
if [ -z "$1" ]; then
    echo "Usage: $0 <backup_file_path_or_filename>"
    exit 1
fi

# تحديد المسار الكامل للملف
INPUT="$1"
if [[ "$INPUT" == /* ]]; then
    # مسار كامل (يبدأ بـ /)
    BACKUP_FILE="$INPUT"
else
    # اسم ملف فقط — نبحث في المسار الافتراضي
    BACKUP_FILE="${DEFAULT_BACKUP_DIR}/$INPUT"
fi

log "=========================================="
log "بدء عملية الاستعادة..."
log "ملف النسخة: $BACKUP_FILE"

# التحقق من وجود الملف
if [ ! -f "$BACKUP_FILE" ]; then
    log_error "ملف النسخة غير موجود: $BACKUP_FILE"
    exit 1
fi

# التحقق من أن الملف غير فارغ
if [ ! -s "$BACKUP_FILE" ]; then
    log_error "ملف النسخة فارغ"
    exit 1
fi

# عرض حجم الملف
FILE_SIZE=$(ls -lh "$BACKUP_FILE" | awk '{print $5}')
log "📦 حجم ملف النسخة: $FILE_SIZE"

verifier="$(dirname -- "${BASH_SOURCE[0]}")/verify-backup.sh"
if ! bash "$verifier" "$BACKUP_FILE"; then
    log_error "فشل فحص النسخة قبل الاستعادة — راجع السجلات"
    exit 1
fi

log "جاري استعادة قاعدة البيانات ${POSTGRES_DB:-saraya_erp}..."

if gzip -dc -- "$BACKUP_FILE" | PGPASSWORD=${POSTGRES_PASSWORD:-} pg_restore \
    -h "${POSTGRES_HOST:-postgres}" \
    -U "${POSTGRES_USER:-admin}" \
    -d "${POSTGRES_DB:-saraya_erp}" \
    --clean --if-exists --single-transaction; then
    
    log "✅ تمت الاستعادة بنجاح"
else
    log_error "❌ فشلت الاستعادة — راجع السجلات"
    exit 1
fi

log "=========================================="
