#!/bin/bash
# ============================================
# Saraya ERP - Backup Worker v3.0
# Watches trigger files from Backend and runs backup/verify/restore operations
# Supports dual-path backups, retention overrides, verification, and JSONL history
# ============================================

set -e

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
BACKUP_DIR="/backups"
TRIGGER_BACKUP="${BACKUP_DIR}/trigger_backup"
TRIGGER_RESTORE="${BACKUP_DIR}/trigger_restore"
TRIGGER_VERIFY="${BACKUP_DIR}/trigger_verify"
STATUS_FILE="${BACKUP_DIR}/worker_status.json"
HEARTBEAT_FILE="${BACKUP_DIR}/worker_heartbeat"
HISTORY_FILE="${BACKUP_DIR}/backup_history.jsonl"
VERIFY_TSV="${BACKUP_DIR}/.verify_records.tsv"
VERIFY_RESULTS_FILE="${BACKUP_DIR}/verify_results.json"

LAST_BACKUP_RESULT=""
LAST_BACKUP_TIMESTAMP=""
LAST_BACKUP_FILENAME=""
LAST_BACKUP_DURATION=""

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1"
}

json_escape() {
    local s=${1:-}
    s=${s//\\/\\\\}
    s=${s//\"/\\\"}
    s=${s//$'\r'/}
    s=${s//$'\n'/\\n}
    s=${s//$'\t'/\\t}
    printf '%s' "$s"
}

extract_json_field() {
    local json=$1
    local key=$2
    local val=""
    if command -v jq >/dev/null 2>&1; then
        val=$(printf '%s' "$json" | jq -r --arg k "$key" 'if .[$k] == null then "" else (.[$k] | tostring) end' 2>/dev/null || true)
    else
        val=$(printf '%s' "$json" | tr '\n' ' ' | sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"\?\([^\",}]*\)\"\?.*/\1/p" | head -n 1 || true)
        if [[ "$val" == "null" ]]; then
            val=""
        fi
    fi
    printf '%s' "$val"
}

write_atomic() {
    local target=$1
    local content=$2
    local draft
    draft=$(mktemp "${BACKUP_DIR}/.saraya-atomic.XXXXXXXX")
    printf '%s\n' "$content" > "$draft"
    chmod 0644 "$draft"
    mv -f -- "$draft" "$target"
}

if [[ -f "$STATUS_FILE" ]]; then
    prev_status=$(cat "$STATUS_FILE" 2>/dev/null || true)
    LAST_BACKUP_RESULT=$(extract_json_field "$prev_status" "lastBackupResult")
    LAST_BACKUP_TIMESTAMP=$(extract_json_field "$prev_status" "lastBackupTimestamp")
    LAST_BACKUP_FILENAME=$(extract_json_field "$prev_status" "lastBackupFilename")
    LAST_BACKUP_DURATION=$(extract_json_field "$prev_status" "lastBackupDurationSec")
fi

write_worker_status() {
    local status=$1
    local operation=$2
    local last_result=$3
    local last_operation=$4
    local message=$5
    local extra=${6:-}

    local parts=()
    parts+=("\"status\": \"$(json_escape "$status")\"")
    if [[ -n "$operation" ]]; then
        parts+=("\"operation\": \"$(json_escape "$operation")\"")
    fi
    if [[ -n "$last_result" ]]; then
        parts+=("\"lastResult\": \"$(json_escape "$last_result")\"")
    fi
    if [[ -n "$last_operation" ]]; then
        parts+=("\"lastOperation\": \"$(json_escape "$last_operation")\"")
    fi
    if [[ -n "$message" ]]; then
        parts+=("\"message\": \"$(json_escape "$message")\"")
    fi
    if [[ -n "$LAST_BACKUP_RESULT" ]]; then
        parts+=("\"lastBackupResult\": \"$(json_escape "$LAST_BACKUP_RESULT")\"")
    fi
    if [[ -n "$LAST_BACKUP_TIMESTAMP" ]]; then
        parts+=("\"lastBackupTimestamp\": \"$(json_escape "$LAST_BACKUP_TIMESTAMP")\"")
    fi
    if [[ -n "$LAST_BACKUP_FILENAME" ]]; then
        parts+=("\"lastBackupFilename\": \"$(json_escape "$LAST_BACKUP_FILENAME")\"")
    fi
    if [[ -n "$LAST_BACKUP_DURATION" && "$LAST_BACKUP_DURATION" =~ ^[0-9]+$ ]]; then
        parts+=("\"lastBackupDurationSec\": ${LAST_BACKUP_DURATION}")
    fi
    parts+=("\"timestamp\": \"$(date +%s)\"")
    if [[ -n "$extra" ]]; then
        parts+=("$extra")
    fi

    local joined=""
    local idx=0
    for item in "${parts[@]}"; do
        if (( idx > 0 )); then
            joined+=", "
        fi
        joined+="$item"
        idx=$(( idx + 1 ))
    done
    write_atomic "$STATUS_FILE" "{${joined}}"
}

append_history() {
    local operation=$1
    local op_status=$2
    local filename=$3
    local target_path=$4
    local duration_sec=$5
    local message=$6

    local ts
    ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    if [[ ! "$duration_sec" =~ ^[0-9]+$ ]]; then
        duration_sec=0
    fi
    local line="{\"timestamp\":\"$(json_escape "$ts")\",\"operation\":\"$(json_escape "$operation")\",\"status\":\"$(json_escape "$op_status")\",\"filename\":\"$(json_escape "$filename")\",\"targetPath\":\"$(json_escape "$target_path")\",\"durationSec\":${duration_sec},\"message\":\"$(json_escape "$message")\"}"

    local draft
    draft=$(mktemp "${BACKUP_DIR}/.history.XXXXXXXX")
    if [[ -f "$HISTORY_FILE" ]]; then
        { tail -n 199 "$HISTORY_FILE" 2>/dev/null || true; printf '%s\n' "$line"; } > "$draft"
    else
        printf '%s\n' "$line" > "$draft"
    fi
    chmod 0644 "$draft"
    mv -f -- "$draft" "$HISTORY_FILE"
}

record_verify_result() {
    local filename=$1
    local verify_status=$2
    local sha256=$3
    local message=$4

    local verified_at
    verified_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    local clean_msg=${message//$'\t'/ }
    clean_msg=${clean_msg//$'\n'/ }

    local tsv_draft
    tsv_draft=$(mktemp "${BACKUP_DIR}/.verify-tsv.XXXXXXXX")
    if [[ -f "$VERIFY_TSV" ]]; then
        awk -F'\t' -v f="$filename" '$1 != f { print $0 }' "$VERIFY_TSV" | tail -n 499 > "$tsv_draft" || true
    fi
    printf '%s\t%s\t%s\t%s\t%s\n' "$filename" "$verify_status" "$verified_at" "$sha256" "$clean_msg" >> "$tsv_draft"
    chmod 0644 "$tsv_draft"
    mv -f -- "$tsv_draft" "$VERIFY_TSV"

    local json_body="{"
    local first=1
    while IFS=$'\t' read -r rec_file rec_status rec_at rec_sha rec_msg; do
        [[ -n "$rec_file" ]] || continue
        if (( first == 0 )); then
            json_body+=","
        fi
        first=0
        json_body+="\"$(json_escape "$rec_file")\":{\"status\":\"$(json_escape "$rec_status")\",\"verifiedAt\":\"$(json_escape "$rec_at")\",\"sha256\":\"$(json_escape "$rec_sha")\",\"message\":\"$(json_escape "$rec_msg")\"}"
    done < "$VERIFY_TSV"
    json_body+="}"
    write_atomic "$VERIFY_RESULTS_FILE" "$json_body"
}

extract_error_summary() {
    local op_log=$1
    local detail=""
    if [[ -f "$op_log" ]]; then
        detail=$(grep -E 'pg_restore: error:|pg_dump: error:|ERROR:|FATAL:|FAIL:' "$op_log" 2>/dev/null | tail -n 1 || true)
        detail=${detail//$'\r'/}
        detail=${detail//$'\n'/ }
        detail=${detail//$'\t'/ }
        detail=${detail:0:220}
    fi
    printf '%s' "$detail"
}

format_failure_message() {
    local base_msg=$1
    local op_log=$2
    local detail
    detail=$(extract_error_summary "$op_log")
    if [[ -n "$detail" ]]; then
        printf '%s — %s' "$base_msg" "$detail"
    else
        printf '%s' "$base_msg"
    fi
}

run_operation() {
    local op_log=$1
    shift
    "$@" > "$op_log" 2>&1 &
    local operation_pid=$!
    while kill -0 "$operation_pid" 2>/dev/null; do
        touch "$HEARTBEAT_FILE"
        sleep 2
    done
    local rc=0
    wait "$operation_pid" || rc=$?
    cat "$op_log" || true
    return "$rc"
}

log "عامل النسخ الاحتياطي v3.0 — يراقب ${BACKUP_DIR}..."
write_worker_status "idle" "" "" "" "Worker ready"

while true; do
    touch "$HEARTBEAT_FILE"

    # ========================================
    # 1. فحص trigger النسخ الاحتياطي
    # ========================================
    if [[ -f "$TRIGGER_BACKUP" ]]; then
        log "⚠️ تم اكتشاف طلب نسخ احتياطي!"
        TRIGGER_CONTENT=$(tr -d '\n' < "$TRIGGER_BACKUP" 2>/dev/null || true)
        rm -f "$TRIGGER_BACKUP"

        PRIMARY_PATH=""
        SECONDARY_PATH=""
        TRIG_RET_DAYS=""
        TRIG_MAX_COUNT=""
        TRIG_MIN_KEEP=""
        TRIG_RET_MODE=""
        TRIG_INCLUDE_UPLOADS=""
        TRIG_VERIFY_AFTER=""

        if echo "$TRIGGER_CONTENT" | grep -q '"primaryPath"'; then
            PRIMARY_PATH=$(extract_json_field "$TRIGGER_CONTENT" "primaryPath")
            SECONDARY_PATH=$(extract_json_field "$TRIGGER_CONTENT" "secondaryPath")
            TRIG_RET_DAYS=$(extract_json_field "$TRIGGER_CONTENT" "retentionDays")
            TRIG_MAX_COUNT=$(extract_json_field "$TRIGGER_CONTENT" "maxBackupCount")
            TRIG_MIN_KEEP=$(extract_json_field "$TRIGGER_CONTENT" "minBackupCount")
            TRIG_RET_MODE=$(extract_json_field "$TRIGGER_CONTENT" "retentionPolicyMode")
            TRIG_INCLUDE_UPLOADS=$(extract_json_field "$TRIGGER_CONTENT" "includeUploads")
            TRIG_VERIFY_AFTER=$(extract_json_field "$TRIGGER_CONTENT" "verifyAfterBackup")
        else
            PRIMARY_PATH="$TRIGGER_CONTENT"
        fi

        if [[ -z "$PRIMARY_PATH" ]]; then
            PRIMARY_PATH="$BACKUP_DIR"
        fi

        BACKUP_ENV_ARGS=()
        if [[ "$TRIG_RET_DAYS" =~ ^[0-9]+$ ]]; then
            BACKUP_ENV_ARGS+=("BACKUP_RETENTION_DAYS=$TRIG_RET_DAYS")
        fi
        if [[ "$TRIG_MAX_COUNT" =~ ^[0-9]+$ ]]; then
            BACKUP_ENV_ARGS+=("BACKUP_MAX_COUNT=$TRIG_MAX_COUNT")
        fi
        if [[ "$TRIG_MIN_KEEP" =~ ^[0-9]+$ ]]; then
            BACKUP_ENV_ARGS+=("BACKUP_MIN_KEEP=$TRIG_MIN_KEEP")
        fi
        if [[ "$TRIG_RET_MODE" == "DAYS" || "$TRIG_RET_MODE" == "COUNT" || "$TRIG_RET_MODE" == "BOTH" ]]; then
            BACKUP_ENV_ARGS+=("BACKUP_RETENTION_MODE=$TRIG_RET_MODE")
        fi
        if [[ "$TRIG_INCLUDE_UPLOADS" == "true" || "$TRIG_INCLUDE_UPLOADS" == "false" ]]; then
            BACKUP_ENV_ARGS+=("BACKUP_INCLUDE_UPLOADS=$TRIG_INCLUDE_UPLOADS")
        fi

        START_EPOCH=$(date +%s)
        OP_LOG=$(mktemp "${BACKUP_DIR}/.op-log.XXXXXXXX")

        if [[ -n "$SECONDARY_PATH" && "$SECONDARY_PATH" != "null" ]]; then
            log "📂 نسخ مزدوج — أساسي: ${PRIMARY_PATH} | ثانوي: ${SECONDARY_PATH}"
            write_worker_status "busy" "backup" "" "" "جاري النسخ المزدوج..."

            BACKUP_OK=true
            PUBLISHED_FILE=""
            PRIMARY_ERR_MSG=""
            if run_operation "$OP_LOG" env "${BACKUP_ENV_ARGS[@]}" bash "${SCRIPT_DIR}/backup.sh" "$PRIMARY_PATH"; then
                log "✅ النسخ الأساسي تم بنجاح: ${PRIMARY_PATH}"
                PUBLISHED_FILE=$(sed -n 's/^BACKUP_PUBLISHED_FILE=//p' "$OP_LOG" | tail -n 1 || true)
            else
                log "❌ فشل النسخ الأساسي"
                BACKUP_OK=false
                PRIMARY_ERR_MSG=$(format_failure_message "فشل النسخ الاحتياطي المزدوج" "$OP_LOG")
            fi

            SECONDARY_OK=true
            if run_operation "$OP_LOG" env "${BACKUP_ENV_ARGS[@]}" bash "${SCRIPT_DIR}/backup.sh" "$SECONDARY_PATH"; then
                log "✅ النسخ الثانوي تم بنجاح: ${SECONDARY_PATH}"
            else
                log "⚠️ فشل النسخ الثانوي (القرص الخارجي قد لا يكون متصلاً)"
                SECONDARY_OK=false
            fi

            if [[ "$BACKUP_OK" == "true" && "$TRIG_VERIFY_AFTER" == "true" && -n "$PUBLISHED_FILE" && -f "${PRIMARY_PATH}/${PUBLISHED_FILE}" ]]; then
                if run_operation "$OP_LOG" bash "${SCRIPT_DIR}/verify-backup.sh" "${PRIMARY_PATH}/${PUBLISHED_FILE}"; then
                    SHA_VAL=$(awk '{print $1}' "${PRIMARY_PATH}/${PUBLISHED_FILE}.sha256" 2>/dev/null || true)
                    record_verify_result "$PUBLISHED_FILE" "passed" "$SHA_VAL" "تم التحقق تلقائياً بعد النسخ"
                else
                    record_verify_result "$PUBLISHED_FILE" "failed" "" "فشل التحقق التلقائي بعد النسخ"
                fi
            fi

            DURATION=$(( $(date +%s) - START_EPOCH ))
            if [[ "$BACKUP_OK" == "true" ]]; then
                LAST_BACKUP_RESULT="success"
                LAST_BACKUP_TIMESTAMP=$(date +%s)
                LAST_BACKUP_FILENAME="$PUBLISHED_FILE"
                LAST_BACKUP_DURATION="$DURATION"
                if [[ "$SECONDARY_OK" == "true" ]]; then
                    MSG="تم النسخ المزدوج بنجاح"
                    write_worker_status "idle" "" "success" "backup" "$MSG" "\"primaryPath\": \"$(json_escape "$PRIMARY_PATH")\", \"secondaryPath\": \"$(json_escape "$SECONDARY_PATH")\""
                    append_history "backup" "success" "$PUBLISHED_FILE" "$PRIMARY_PATH" "$DURATION" "$MSG"
                else
                    MSG="تم النسخ الأساسي فقط — فشل القرص الخارجي"
                    write_worker_status "idle" "" "success" "backup" "$MSG" "\"primaryPath\": \"$(json_escape "$PRIMARY_PATH")\", \"secondaryFailed\": true"
                    append_history "backup" "warning" "$PUBLISHED_FILE" "$PRIMARY_PATH" "$DURATION" "$MSG"
                fi
            else
                LAST_BACKUP_RESULT="error"
                LAST_BACKUP_TIMESTAMP=$(date +%s)
                LAST_BACKUP_DURATION="$DURATION"
                MSG="${PRIMARY_ERR_MSG:-فشل النسخ الاحتياطي المزدوج}"
                write_worker_status "idle" "" "error" "backup" "$MSG"
                append_history "backup" "error" "$PUBLISHED_FILE" "$PRIMARY_PATH" "$DURATION" "$MSG"
            fi
        else
            log "📂 نسخ عادي — المسار: ${PRIMARY_PATH}"
            write_worker_status "busy" "backup" "" "" "جاري النسخ الاحتياطي إلى ${PRIMARY_PATH}..."

            PUBLISHED_FILE=""
            if run_operation "$OP_LOG" env "${BACKUP_ENV_ARGS[@]}" bash "${SCRIPT_DIR}/backup.sh" "$PRIMARY_PATH"; then
                PUBLISHED_FILE=$(sed -n 's/^BACKUP_PUBLISHED_FILE=//p' "$OP_LOG" | tail -n 1 || true)
                if [[ "$TRIG_VERIFY_AFTER" == "true" && -n "$PUBLISHED_FILE" && -f "${PRIMARY_PATH}/${PUBLISHED_FILE}" ]]; then
                    if run_operation "$OP_LOG" bash "${SCRIPT_DIR}/verify-backup.sh" "${PRIMARY_PATH}/${PUBLISHED_FILE}"; then
                        SHA_VAL=$(awk '{print $1}' "${PRIMARY_PATH}/${PUBLISHED_FILE}.sha256" 2>/dev/null || true)
                        record_verify_result "$PUBLISHED_FILE" "passed" "$SHA_VAL" "تم التحقق تلقائياً بعد النسخ"
                    else
                        record_verify_result "$PUBLISHED_FILE" "failed" "" "فشل التحقق التلقائي بعد النسخ"
                    fi
                fi
                DURATION=$(( $(date +%s) - START_EPOCH ))
                LAST_BACKUP_RESULT="success"
                LAST_BACKUP_TIMESTAMP=$(date +%s)
                LAST_BACKUP_FILENAME="$PUBLISHED_FILE"
                LAST_BACKUP_DURATION="$DURATION"
                MSG="تم النسخ الاحتياطي بنجاح"
                write_worker_status "idle" "" "success" "backup" "$MSG" "\"targetPath\": \"$(json_escape "$PRIMARY_PATH")\""
                append_history "backup" "success" "$PUBLISHED_FILE" "$PRIMARY_PATH" "$DURATION" "$MSG"
                log "✅ تم النسخ الاحتياطي بنجاح"
            else
                DURATION=$(( $(date +%s) - START_EPOCH ))
                LAST_BACKUP_RESULT="error"
                LAST_BACKUP_TIMESTAMP=$(date +%s)
                LAST_BACKUP_DURATION="$DURATION"
                MSG=$(format_failure_message "فشل النسخ الاحتياطي" "$OP_LOG")
                write_worker_status "idle" "" "error" "backup" "$MSG" "\"targetPath\": \"$(json_escape "$PRIMARY_PATH")\""
                append_history "backup" "error" "" "$PRIMARY_PATH" "$DURATION" "$MSG"
                log "❌ فشل النسخ الاحتياطي"
            fi
        fi

        rm -f -- "$OP_LOG"
    fi

    # ========================================
    # 2. فحص trigger التحقق من السلامة
    # ========================================
    if [[ -f "$TRIGGER_VERIFY" ]]; then
        log "🔍 تم اكتشاف طلب فحص سلامة نسخة!"
        VERIFY_CONTENT=$(tr -d '\n' < "$TRIGGER_VERIFY" 2>/dev/null || true)
        rm -f "$TRIGGER_VERIFY"

        VERIFY_PATH=""
        VERIFY_FILENAME=""
        if echo "$VERIFY_CONTENT" | grep -q '"filePath"'; then
            VERIFY_PATH=$(extract_json_field "$VERIFY_CONTENT" "filePath")
            VERIFY_FILENAME=$(extract_json_field "$VERIFY_CONTENT" "filename")
        else
            VERIFY_PATH="$VERIFY_CONTENT"
        fi
        if [[ -z "$VERIFY_FILENAME" && -n "$VERIFY_PATH" ]]; then
            VERIFY_FILENAME=$(basename -- "$VERIFY_PATH")
        fi

        if [[ -z "$VERIFY_PATH" || ! -f "$VERIFY_PATH" ]]; then
            log "❌ ملف الفحص غير موجود: ${VERIFY_PATH}"
            if [[ -n "$VERIFY_FILENAME" ]]; then
                record_verify_result "$VERIFY_FILENAME" "failed" "" "ملف النسخة غير موجود"
            fi
            write_worker_status "idle" "" "error" "verify" "ملف النسخة غير موجود"
            append_history "verify" "error" "$VERIFY_FILENAME" "$VERIFY_PATH" 0 "ملف النسخة غير موجود"
        else
            START_EPOCH=$(date +%s)
            OP_LOG=$(mktemp "${BACKUP_DIR}/.op-log.XXXXXXXX")
            write_worker_status "busy" "verify" "" "" "جاري فحص سلامة ${VERIFY_FILENAME}..."
            if run_operation "$OP_LOG" bash "${SCRIPT_DIR}/verify-backup.sh" "$VERIFY_PATH"; then
                DURATION=$(( $(date +%s) - START_EPOCH ))
                SHA_VAL=$(awk '{print $1}' "${VERIFY_PATH}.sha256" 2>/dev/null || true)
                MSG="اجتازت النسخة فحص البصمة والبنية بنجاح"
                record_verify_result "$VERIFY_FILENAME" "passed" "$SHA_VAL" "$MSG"
                write_worker_status "idle" "" "success" "verify" "$MSG"
                append_history "verify" "success" "$VERIFY_FILENAME" "$(dirname -- "$VERIFY_PATH")" "$DURATION" "$MSG"
            else
                DURATION=$(( $(date +%s) - START_EPOCH ))
                MSG=$(format_failure_message "فشل فحص سلامة الأرشيف" "$OP_LOG")
                record_verify_result "$VERIFY_FILENAME" "failed" "" "$MSG"
                write_worker_status "idle" "" "error" "verify" "$MSG"
                append_history "verify" "error" "$VERIFY_FILENAME" "$(dirname -- "$VERIFY_PATH")" "$DURATION" "$MSG"
            fi
            rm -f -- "$OP_LOG"
        fi
    fi

    # ========================================
    # 3. فحص trigger الاستعادة
    # ========================================
    if [[ -f "$TRIGGER_RESTORE" ]]; then
        log "⚠️ تم اكتشاف طلب استعادة!"
        RESTORE_CONTENT=$(tr -d '\n' < "$TRIGGER_RESTORE" 2>/dev/null || true)
        rm -f "$TRIGGER_RESTORE"

        RESTORE_PATH=""
        PRE_RESTORE_BACKUP="false"
        if echo "$RESTORE_CONTENT" | grep -q '"filePath"'; then
            RESTORE_PATH=$(extract_json_field "$RESTORE_CONTENT" "filePath")
            PRE_RESTORE_BACKUP=$(extract_json_field "$RESTORE_CONTENT" "preRestoreBackup")
        else
            RESTORE_PATH="$RESTORE_CONTENT"
        fi

        if [[ -z "$RESTORE_PATH" ]]; then
            log "خطأ: ملف trigger الاستعادة فارغ"
            continue
        fi

        FILENAME=$(basename -- "$RESTORE_PATH")
        if [[ ! -f "$RESTORE_PATH" ]]; then
            log "خطأ: الملف غير موجود: ${RESTORE_PATH}"
            write_worker_status "idle" "" "error" "restore" "الملف غير موجود"
            append_history "restore" "error" "$FILENAME" "$(dirname -- "$RESTORE_PATH")" 0 "الملف غير موجود"
            continue
        fi

        START_EPOCH=$(date +%s)
        OP_LOG=$(mktemp "${BACKUP_DIR}/.op-log.XXXXXXXX")
        log "📂 ملف الاستعادة: ${RESTORE_PATH}"
        write_worker_status "busy" "restore" "" "" "جاري استعادة ${FILENAME}..."

        ABORT_RESTORE=false
        if [[ "$PRE_RESTORE_BACKUP" == "true" ]]; then
            log "🛡️ إنشاء نسخة أمان قبل الاستعادة..."
            if ! run_operation "$OP_LOG" bash "${SCRIPT_DIR}/backup.sh" "$BACKUP_DIR"; then
                DURATION=$(( $(date +%s) - START_EPOCH ))
                MSG=$(format_failure_message "أُلغيت الاستعادة بسبب فشل إنشاء نسخة الأمان المسبقة" "$OP_LOG")
                write_worker_status "idle" "" "error" "restore" "$MSG"
                append_history "restore" "error" "$FILENAME" "$(dirname -- "$RESTORE_PATH")" "$DURATION" "$MSG"
                ABORT_RESTORE=true
            else
                PRE_FILE=$(sed -n 's/^BACKUP_PUBLISHED_FILE=//p' "$OP_LOG" | tail -n 1 || true)
                append_history "backup" "success" "$PRE_FILE" "$BACKUP_DIR" 0 "نسخة أمان تلقائية قبل الاستعادة"
            fi
        fi

        if [[ "$ABORT_RESTORE" == "false" ]]; then
            if run_operation "$OP_LOG" bash "${SCRIPT_DIR}/restore.sh" "$RESTORE_PATH"; then
                DURATION=$(( $(date +%s) - START_EPOCH ))
                MSG="تمت استعادة قاعدة البيانات بنجاح"
                write_worker_status "idle" "" "success" "restore" "$MSG"
                append_history "restore" "success" "$FILENAME" "$(dirname -- "$RESTORE_PATH")" "$DURATION" "$MSG"
                log "✅ تمت الاستعادة بنجاح"
            else
                DURATION=$(( $(date +%s) - START_EPOCH ))
                MSG=$(format_failure_message "فشلت عملية الاستعادة" "$OP_LOG")
                write_worker_status "idle" "" "error" "restore" "$MSG"
                append_history "restore" "error" "$FILENAME" "$(dirname -- "$RESTORE_PATH")" "$DURATION" "$MSG"
                log "❌ فشلت الاستعادة"
            fi
        fi

        rm -f -- "$OP_LOG"
    fi

    sleep 5
done
