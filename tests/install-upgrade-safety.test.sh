#!/bin/bash
# Run in a disposable Linux container. Docker and jq are simulated.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source "$repo/scripts/install.sh"

tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT
export INSTALL_DIR="$tmp/site"
mkdir -p "$INSTALL_DIR" "$tmp/bin"
touch "$INSTALL_DIR/synthetic-existing-file"
if require_unused_install_directory; then exit 1; fi
test -f "$INSTALL_DIR/synthetic-existing-file"
rm -- "$INSTALL_DIR/synthetic-existing-file"
require_unused_install_directory

docker() {
    case "$*" in
        'ps -a --format {{.Names}}') printf '%s\n' "${TEST_CONTAINERS:-}" ;;
        'volume ls --format {{.Name}}') printf '%s\n' "${TEST_VOLUMES:-}" ;;
        *) return 1 ;;
    esac
}
TEST_CONTAINERS=saraya_db
if require_unused_docker_storage; then exit 1; fi
TEST_CONTAINERS=''
TEST_VOLUMES=opt_saraya_postgres_data
if require_unused_docker_storage; then exit 1; fi
TEST_VOLUMES=''
require_unused_docker_storage
if select_install_release main; then exit 1; fi
commit=0123456789abcdef0123456789abcdef01234567
select_install_release "$commit"
[[ "$BRANCH" == "$commit" && "$RELEASE_TAG" == "sha-$commit" ]]

touch "$INSTALL_DIR/docker-compose.production.yml" "$INSTALL_DIR/.env.production"
export PATH="$tmp/bin:$PATH" TEST_CALLS="$tmp/calls"
cat > "$tmp/bin/jq" <<'EOF'
#!/bin/bash
cat
EOF
cat > "$tmp/bin/docker" <<'EOF'
#!/bin/bash
echo "$*" >> "$TEST_CALLS"
case "$*" in
    *' config --format json') printf 'ghcr.io/test/saraya-backend:%s\nghcr.io/test/saraya-frontend:%s\n' "$TEST_TAG" "$TEST_TAG" ;;
    pull*) ;;
    image\ inspect*) echo desired ;;
    *' ps -q '*) echo running-id ;;
    inspect*) echo running-image ;;
    *' exec -T backup '*) exit "${TEST_BACKUP_EXIT:-0}" ;;
    *' up -d '*) exit "${TEST_HEALTH_EXIT:-0}" ;;
    *' restart nginx'|*' exec -T nginx '*) ;;
    *) exit 1 ;;
esac
EOF
chmod +x "$tmp/bin/"*
if TEST_TAG=latest bash "$repo/scripts/auto-update.sh"; then exit 1; fi
if grep -q '^pull ' "$TEST_CALLS"; then exit 1; fi

export TEST_TAG="sha-$commit"
: > "$TEST_CALLS"
if TEST_BACKUP_EXIT=1 bash "$repo/scripts/auto-update.sh"; then exit 1; fi
if grep -q ' up -d ' "$TEST_CALLS"; then exit 1; fi

: > "$TEST_CALLS"
if TEST_HEALTH_EXIT=1 bash "$repo/scripts/auto-update.sh"; then exit 1; fi
grep -q ' exec -T backup ' "$TEST_CALLS"
if grep -q ' restart nginx' "$TEST_CALLS"; then exit 1; fi

: > "$TEST_CALLS"
bash "$repo/scripts/auto-update.sh"
grep -q ' exec -T nginx ' "$TEST_CALLS"

export TEST_TAG="v2.0.0"
: > "$TEST_CALLS"
bash "$repo/scripts/auto-update.sh"
grep -q ' exec -T nginx ' "$TEST_CALLS"
echo 'PASS: Existing installation protected and controlled update exercised.'
