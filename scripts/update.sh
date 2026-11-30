#!/bin/bash
# Apply the release selected in the site's Compose configuration.
set -e
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
export INSTALL_DIR=$(dirname -- "$script_dir")
exec bash "$script_dir/auto-update.sh" "$@"
