#!/bin/bash
# Write and validate a backup before making it visible to the worker and UI.
set -euo pipefail
umask 077

default_backup_dir=/backups
backup_dir=${1:-$default_backup_dir}
stamp=$(date +%Y-%m-%d_%H-%M-%S)
database_archive="saraya_backup_${stamp}.sql.gz"
uploads_archive="saraya_uploads_${stamp}.tar.gz"
retention_days=${BACKUP_RETENTION_DAYS:-30}

if [[ ! "$retention_days" =~ ^[0-9]+$ ]]; then
    echo 'BACKUP_RETENTION_DAYS must be a non-negative integer.' >&2
    exit 1
fi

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
if [[ -d /uploads ]]; then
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

publish_backup "$backup_dir" "$staging"
echo "Backup published: $backup_dir/$database_archive"

if [[ "$backup_dir" != "$default_backup_dir" ]]; then
    if publish_backup "$default_backup_dir" "$backup_dir"; then
        echo "Additional backup copy published: $default_backup_dir/$database_archive"
    else
        echo "WARNING: Could not publish the additional copy to $default_backup_dir." >&2
    fi
fi

if ! find "$backup_dir" -maxdepth 1 -type f \
    \( -name 'saraya_backup_*.sql.gz' -o -name 'saraya_backup_*.sql.gz.sha256' \
       -o -name 'saraya_uploads_*.tar.gz' -o -name 'saraya_uploads_*.tar.gz.sha256' \) \
    -mtime "+$retention_days" -delete; then
    echo "WARNING: Could not enforce retention in $backup_dir." >&2
fi
