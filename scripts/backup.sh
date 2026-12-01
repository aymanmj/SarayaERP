#!/bin/bash
# Write and validate a backup before making it visible to the worker and UI.
set -euo pipefail
umask 077

default_backup_dir=/backups
backup_dir=${1:-$default_backup_dir}
config_file="$default_backup_dir/backup_config.json"
stamp=$(date +%Y-%m-%d_%H-%M-%S)
database_archive="saraya_backup_${stamp}.sql.gz"
uploads_archive="saraya_uploads_${stamp}.tar.gz"

read_config_value() {
    local key=$1
    local raw=""
    if [[ ! -f "$config_file" ]]; then
        return 0
    fi
    if command -v jq >/dev/null 2>&1; then
        raw=$(jq -r --arg k "$key" '.[$k] // empty' "$config_file" 2>/dev/null || true)
    else
        raw=$(tr '\n' ' ' < "$config_file" | sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"\?\([^\",}]*\)\"\?.*/\1/p" | head -n 1 || true)
    fi
    printf '%s' "${raw// /}"
}

retention_days=${BACKUP_RETENTION_DAYS:-$(read_config_value retentionDays)}
retention_days=${retention_days:-30}
max_count=${BACKUP_MAX_COUNT:-$(read_config_value maxBackupCount)}
max_count=${max_count:-0}
min_keep=${BACKUP_MIN_KEEP:-$(read_config_value minBackupCount)}
min_keep=${min_keep:-3}
retention_mode=${BACKUP_RETENTION_MODE:-$(read_config_value retentionPolicyMode)}
retention_mode=${retention_mode:-BOTH}
include_uploads=${BACKUP_INCLUDE_UPLOADS:-$(read_config_value includeUploads)}
include_uploads=${include_uploads:-true}

if [[ ! "$retention_days" =~ ^[0-9]+$ ]]; then
    echo 'BACKUP_RETENTION_DAYS must be a non-negative integer.' >&2
    exit 1
fi
if [[ ! "$max_count" =~ ^[0-9]+$ ]]; then
    echo 'BACKUP_MAX_COUNT must be a non-negative integer.' >&2
    exit 1
fi
if [[ ! "$min_keep" =~ ^[0-9]+$ ]] || (( min_keep < 1 )); then
    echo 'BACKUP_MIN_KEEP must be an integer >= 1.' >&2
    exit 1
fi
case "$retention_mode" in
    DAYS|COUNT|BOTH) ;;
    *)
        echo 'BACKUP_RETENTION_MODE must be DAYS, COUNT, or BOTH.' >&2
        exit 1
        ;;
esac
case "$include_uploads" in
    true|false) ;;
    *)
        echo 'BACKUP_INCLUDE_UPLOADS must be true or false.' >&2
        exit 1
        ;;
esac

mkdir -p -- "$backup_dir"
backup_dir=$(cd -- "$backup_dir" && pwd -P)
staging=$(mktemp -d "$backup_dir/.saraya-backup.XXXXXXXX")
trap 'rm -f -- "$staging"/*; rmdir -- "$staging"' EXIT
trap 'exit 1' HUP INT TERM

echo "Starting PostgreSQL backup: $backup_dir"
PGPASSWORD=${POSTGRES_PASSWORD:-} pg_dump -Fc \
    -h "${POSTGRES_HOST:-postgres}" \
    -U "${POSTGRES_USER:-admin}" \
    -d "${POSTGRES_DB:-saraya_erp}" \
    | gzip > "$staging/$database_archive"

gzip -dc -- "$staging/$database_archive" | pg_restore --file=/dev/null

artifacts=("$database_archive")
if [[ "$include_uploads" == "true" && -d /uploads ]]; then
    tar -czf "$staging/$uploads_archive" -C /uploads .
    tar -tzf "$staging/$uploads_archive" > /dev/null
    artifacts+=("$uploads_archive")
fi
(
    cd -- "$staging"
    for artifact in "${artifacts[@]}"; do
        sha256sum "$artifact" > "$artifact.sha256"
    done
)

publish_backup() (
    local target=$1
    local source=$2
    local lock="$target/.saraya-publish-$stamp"
    mkdir -p -- "$target" || return 1
    if ! mkdir -- "$lock"; then
        echo "A backup is already being published for $stamp in $target." >&2
        return 1
    fi
    trap 'rm -f -- "$lock"/*; rmdir -- "$lock"' EXIT
    trap 'exit 1' HUP INT TERM

    local files=("$database_archive.sha256")
    if [[ -f "$source/$uploads_archive" ]]; then
        files+=("$uploads_archive" "$uploads_archive.sha256")
    fi
    # Consumers discover a backup by its database filename. Publish it last.
    files+=("$database_archive")

    local file
    for file in "${files[@]}"; do
        if [[ -e "$target/$file" ]]; then
            echo "Refusing to overwrite $target/$file." >&2
            return 1
        fi
    done

    if [[ "$target" != "$backup_dir" ]]; then
        for file in "${files[@]}"; do
            cp -- "$source/$file" "$lock/$file" || return 1
        done
        source=$lock
    fi

    local published=()
    for file in "${files[@]}"; do
        if ! mv -- "$source/$file" "$target/$file"; then
            for file in "${published[@]}"; do
                rm -f -- "$target/$file"
            done
            return 1
        fi
        published+=("$file")
    done
)

enforce_retention() {
    local target_dir=$1
    [[ -d "$target_dir" ]] || return 0

    local entries=()
    local candidate mtime
    shopt -s nullglob
    for candidate in "$target_dir"/saraya_backup_*.sql.gz; do
        [[ -f "$candidate" ]] || continue
        mtime=$(stat -c '%Y' "$candidate" 2>/dev/null || echo 0)
        entries+=("${mtime}"$'\t'"${candidate}")
    done
    shopt -u nullglob

    (( ${#entries[@]} > min_keep )) || return 0

    local now_epoch cutoff_epoch
    now_epoch=$(date +%s)
    cutoff_epoch=$(( now_epoch - retention_days * 86400 ))

    local sorted_lines=()
    mapfile -t sorted_lines < <(printf '%s\n' "${entries[@]}" | sort -t$'\t' -k1,1nr -k2,2r)

    local index=0
    local line file_mtime file_path base_name file_stamp
    for line in "${sorted_lines[@]}"; do
        index=$(( index + 1 ))
        if (( index <= min_keep )); then
            continue
        fi
        file_mtime=${line%%$'\t'*}
        file_path=${line#*$'\t'}
        local should_delete=false
        if [[ "$retention_mode" == "COUNT" || "$retention_mode" == "BOTH" ]]; then
            if (( max_count > 0 && index > max_count )); then
                should_delete=true
            fi
        fi
        if [[ "$retention_mode" == "DAYS" || "$retention_mode" == "BOTH" ]]; then
            if (( retention_days > 0 && file_mtime < cutoff_epoch )); then
                should_delete=true
            fi
        fi
        if [[ "$should_delete" == "true" ]]; then
            base_name=${file_path##*/}
            file_stamp=${base_name#saraya_backup_}
            file_stamp=${file_stamp%.sql.gz}
            rm -f -- \
                "$target_dir/saraya_backup_${file_stamp}.sql.gz" \
                "$target_dir/saraya_backup_${file_stamp}.sql.gz.sha256" \
                "$target_dir/saraya_uploads_${file_stamp}.tar.gz" \
                "$target_dir/saraya_uploads_${file_stamp}.tar.gz.sha256"
            echo "Pruned expired backup set: $base_name"
        fi
    done
}

publish_backup "$backup_dir" "$staging"
echo "Backup published: $backup_dir/$database_archive"
echo "BACKUP_PUBLISHED_FILE=$database_archive"

if [[ "$backup_dir" != "$default_backup_dir" ]]; then
    if publish_backup "$default_backup_dir" "$backup_dir"; then
        echo "Additional backup copy published: $default_backup_dir/$database_archive"
        if ! enforce_retention "$default_backup_dir"; then
            echo "WARNING: Could not enforce retention in $default_backup_dir." >&2
        fi
    else
        echo "WARNING: Could not publish the additional copy to $default_backup_dir." >&2
    fi
fi

if ! enforce_retention "$backup_dir"; then
    echo "WARNING: Could not enforce retention in $backup_dir." >&2
fi
