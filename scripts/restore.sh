#!/bin/bash
# ============================================
# Saraya ERP - Database Restore Script
# Uses atomic staging-database restore + swap to avoid
# single-transaction max_locks_per_transaction exhaustion.
# Accepts a full archive path or a filename under /backups.
# ============================================

set -eo pipefail

DEFAULT_BACKUP_DIR="/backups"
PG_HOST="${POSTGRES_HOST:-postgres}"
PG_USER="${POSTGRES_USER:-admin}"
TARGET_DB="${POSTGRES_DB:-saraya_erp}"
export PGPASSWORD="${POSTGRES_PASSWORD:-}"

log() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1"
}

log_error() {
    log "ERROR: $1" >&2
}

sql_ident() {
    local v=${1//\"/\"\"}
    printf '"%s"' "$v"
}

sql_lit() {
    local v=${1//\'/\'\'}
    printf "'%s'" "$v"
}

if [ -z "${1:-}" ]; then
    echo "Usage: $0 <backup_file_path_or_filename>"
    exit 1
fi

if [[ -z "$TARGET_DB" || "$TARGET_DB" == */* || "$TARGET_DB" == *$'\n'* || "$TARGET_DB" == *$'\r'* ]]; then
    log_error "اسم قاعدة البيانات الهدف غير صالح"
    exit 1
fi

case "$TARGET_DB" in
    postgres|template0|template1)
        log_error "مرفوض: لا يمكن استعادة قاعدة بيانات نظامية (${TARGET_DB})"
        exit 1
        ;;
esac

INPUT="$1"
if [[ "$INPUT" == /* ]]; then
    BACKUP_FILE="$INPUT"
else
    BACKUP_FILE="${DEFAULT_BACKUP_DIR}/$INPUT"
fi

log "=========================================="
log "بدء عملية الاستعادة..."
log "ملف النسخة: $BACKUP_FILE"

if [ ! -f "$BACKUP_FILE" ]; then
    log_error "ملف النسخة غير موجود: $BACKUP_FILE"
    exit 1
fi

if [ ! -s "$BACKUP_FILE" ]; then
    log_error "ملف النسخة فارغ"
    exit 1
fi

FILE_SIZE=$(ls -lh "$BACKUP_FILE" | awk '{print $5}')
log "📦 حجم ملف النسخة: $FILE_SIZE"

verifier="$(dirname -- "${BASH_SOURCE[0]}")/verify-backup.sh"
if ! bash "$verifier" "$BACKUP_FILE"; then
    log_error "فشل فحص النسخة قبل الاستعادة — راجع السجلات"
    exit 1
fi

psql_maint() {
    psql -XAt -v ON_ERROR_STOP=1 -h "$PG_HOST" -U "$PG_USER" -d postgres "$@"
}

can_stage_swap=$(psql_maint -c "SELECT CASE WHEN rolsuper OR rolcreatedb THEN '1' ELSE '0' END FROM pg_roles WHERE rolname = current_user;" 2>/dev/null || echo "0")

if [[ "$can_stage_swap" != "1" ]]; then
    log "⚠️ المستخدم الحالي لا يملك صلاحية CREATEDB على قاعدة الصيانة — سيتم استخدام الاستعادة المباشرة بدون معاملة واحدة..."
    psql -X -h "$PG_HOST" -U "$PG_USER" -d "$TARGET_DB" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $(sql_lit "$TARGET_DB") AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true

    if gzip -dc -- "$BACKUP_FILE" | pg_restore \
        -h "$PG_HOST" \
        -U "$PG_USER" \
        -d "$TARGET_DB" \
        --clean --if-exists --exit-on-error --no-owner; then
        psql -X -h "$PG_HOST" -U "$PG_USER" -d "$TARGET_DB" -c "ANALYZE;" >/dev/null 2>&1 || true
        log "✅ تمت الاستعادة بنجاح"
        log "=========================================="
        exit 0
    else
        log_error "❌ فشلت الاستعادة المباشرة — راجع السجلات"
        exit 1
    fi
fi

db_meta=$(psql_maint -F $'\t' -c "SELECT pg_encoding_to_char(encoding), datcollate, datctype, pg_get_userbyid(datdba), COALESCE(datlocprovider::text, 'c'), COALESCE(daticulocale, '') FROM pg_database WHERE datname = $(sql_lit "$TARGET_DB");" 2>/dev/null || true)

if [[ -z "$db_meta" ]]; then
    log_error "تعذر قراءة بيانات قاعدة البيانات الهدف: ${TARGET_DB}"
    exit 1
fi

IFS=$'\t' read -r db_enc db_collate db_ctype db_owner db_locprovider db_iculocale <<< "$db_meta"

stamp_suffix="_$$_$(date +%s)"
prefix="${TARGET_DB:0:38}"
STAGE_DB="${prefix}_rst${stamp_suffix}"
PREV_DB="${prefix}_prv${stamp_suffix}"

TARGET_LOCKED=false
SWAP_RENAMED_TARGET=false
RESTORE_COMMITTED=false

cleanup_restore() {
    local exit_code=$?
    if [[ "$RESTORE_COMMITTED" != "true" ]]; then
        if [[ "$SWAP_RENAMED_TARGET" == "true" ]]; then
            local target_exists prev_exists
            target_exists=$(psql_maint -c "SELECT COUNT(*) FROM pg_database WHERE datname = $(sql_lit "$TARGET_DB");" 2>/dev/null || echo "0")
            prev_exists=$(psql_maint -c "SELECT COUNT(*) FROM pg_database WHERE datname = $(sql_lit "$PREV_DB");" 2>/dev/null || echo "0")
            if [[ "$target_exists" == "0" && "$prev_exists" == "1" ]]; then
                psql_maint -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $(sql_lit "$PREV_DB") AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
                psql_maint -c "ALTER DATABASE $(sql_ident "$PREV_DB") RENAME TO $(sql_ident "$TARGET_DB");" >/dev/null 2>&1 || true
            fi
        fi
        if [[ "$TARGET_LOCKED" == "true" ]]; then
            psql_maint -c "ALTER DATABASE $(sql_ident "$TARGET_DB") WITH ALLOW_CONNECTIONS true;" >/dev/null 2>&1 || true
        fi
        if [[ -n "$STAGE_DB" ]]; then
            psql_maint -c "DROP DATABASE IF EXISTS $(sql_ident "$STAGE_DB") WITH (FORCE);" >/dev/null 2>&1 || true
        fi
    fi
    return "$exit_code"
}

trap cleanup_restore EXIT

log "جاري إنشاء قاعدة مرحلية معزولة (${STAGE_DB}) لاستعادة ${TARGET_DB}..."
psql_maint -c "DROP DATABASE IF EXISTS $(sql_ident "$STAGE_DB") WITH (FORCE);" >/dev/null 2>&1 || true

create_sql="CREATE DATABASE $(sql_ident "$STAGE_DB") WITH OWNER $(sql_ident "$db_owner") TEMPLATE template0 ENCODING $(sql_lit "$db_enc") LC_COLLATE $(sql_lit "$db_collate") LC_CTYPE $(sql_lit "$db_ctype")"
if [[ "$db_locprovider" == "i" && -n "$db_iculocale" ]]; then
    create_sql="CREATE DATABASE $(sql_ident "$STAGE_DB") WITH OWNER $(sql_ident "$db_owner") TEMPLATE template0 ENCODING $(sql_lit "$db_enc") LOCALE_PROVIDER icu ICU_LOCALE $(sql_lit "$db_iculocale") LC_COLLATE $(sql_lit "$db_collate") LC_CTYPE $(sql_lit "$db_ctype")"
fi

if ! psql_maint -c "${create_sql};" >/dev/null; then
    log_error "❌ تعذر إنشاء قاعدة البيانات المرحلية (${STAGE_DB})"
    exit 1
fi

log "جاري تحميل النسخة داخل القاعدة المرحلية (${STAGE_DB})..."
if ! gzip -dc -- "$BACKUP_FILE" | pg_restore \
    -h "$PG_HOST" \
    -U "$PG_USER" \
    -d "$STAGE_DB" \
    --exit-on-error \
    --no-owner; then
    log_error "❌ فشلت الاستعادة داخل القاعدة المرحلية — بقيت قاعدة البيانات الأصلية ${TARGET_DB} سليمة دون تعديل"
    exit 1
fi

log "جاري تنفيذ التبديل الذري إلى قاعدة البيانات ${TARGET_DB}..."
psql_maint -c "ALTER DATABASE $(sql_ident "$TARGET_DB") WITH ALLOW_CONNECTIONS false;" >/dev/null
TARGET_LOCKED=true

renamed_target=false
for _attempt in $(seq 1 15); do
    if psql_maint -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ($(sql_lit "$TARGET_DB"), $(sql_lit "$STAGE_DB")) AND pid <> pg_backend_pid();" \
        -c "ALTER DATABASE $(sql_ident "$TARGET_DB") RENAME TO $(sql_ident "$PREV_DB");" >/dev/null 2>&1; then
        renamed_target=true
        SWAP_RENAMED_TARGET=true
        break
    fi
    sleep 0.2
done

if [[ "$renamed_target" != "true" ]]; then
    log_error "❌ تعذر عزل قاعدة البيانات الحالية لإتمام التبديل — بقيت ${TARGET_DB} سليمة"
    exit 1
fi

renamed_stage=false
for _attempt in $(seq 1 5); do
    if psql_maint -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $(sql_lit "$STAGE_DB") AND pid <> pg_backend_pid();" \
        -c "ALTER DATABASE $(sql_ident "$STAGE_DB") RENAME TO $(sql_ident "$TARGET_DB");" >/dev/null 2>&1; then
        renamed_stage=true
        break
    fi
    sleep 0.2
done

if [[ "$renamed_stage" != "true" ]]; then
    log_error "❌ تعذر إعادة تسمية القاعدة المرحلية — جاري التراجع الفوري إلى القاعدة السابقة..."
    exit 1
fi

RESTORE_COMMITTED=true
STAGE_DB=""
psql_maint -c "ALTER DATABASE $(sql_ident "$TARGET_DB") WITH ALLOW_CONNECTIONS true;" >/dev/null
TARGET_LOCKED=false

if ! psql_maint -c "DROP DATABASE IF EXISTS $(sql_ident "$PREV_DB") WITH (FORCE);" >/dev/null 2>&1; then
    log "⚠️ تمت الاستعادة لكن تعذر حذف القاعدة المؤقتة السابقة: ${PREV_DB}"
fi

psql -X -h "$PG_HOST" -U "$PG_USER" -d "$TARGET_DB" -c "ANALYZE;" >/dev/null 2>&1 || true

log "✅ تمت الاستعادة والتبديل الذري بنجاح"
log "=========================================="
