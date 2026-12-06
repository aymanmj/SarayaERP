#!/bin/bash
# ==============================================================================
# Saraya Medical ERP — Air-Gapped / Offline Release Bundle Exporter
# Packages backend + frontend pinned container images + release-manifest.json
# into a checksummed .tar.gz archive for hospitals without internet access.
#
# Usage:
#   bash scripts/export-offline-release.sh <vX.Y.Z|sha-...> [owner] [output-dir]
# ==============================================================================

set -euo pipefail

TAG="${1:-}"
OWNER="${2:-aymanmj}"
OUT_DIR="${3:-./offline-releases}"

if [[ -z "$TAG" ]]; then
  echo "Usage: bash scripts/export-offline-release.sh <vX.Y.Z|sha-...> [ghcr-owner] [output-dir]" >&2
  exit 1
fi

if [[ ! "$TAG" =~ ^(sha-[0-9a-f]{7,40}|v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$ ]]; then
  echo "[ERROR] Refusing to export mutable tag '$TAG'. Use SemVer (vX.Y.Z) or sha-<commit>." >&2
  exit 1
fi

BACKEND_IMAGE="ghcr.io/${OWNER}/saraya-backend:${TAG}"
FRONTEND_IMAGE="ghcr.io/${OWNER}/saraya-frontend:${TAG}"
mkdir -p "$OUT_DIR"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[1/4] Pulling images for offline bundle..."
docker pull "$BACKEND_IMAGE"
docker pull "$FRONTEND_IMAGE"

echo "[2/4] Saving Docker images..."
docker save -o "$WORK_DIR/saraya-images-${TAG}.tar" "$BACKEND_IMAGE" "$FRONTEND_IMAGE"

if [[ -f "release-manifest.json" ]]; then
  cp release-manifest.json "$WORK_DIR/release-manifest.json"
fi

cat > "$WORK_DIR/IMPORT_AND_UPGRADE.txt" <<EOF
Saraya Medical ERP — Offline Upgrade Bundle (${TAG})
===================================================
1. Load container images on air-gapped hospital server:
   docker load -i saraya-images-${TAG}.tar

2. Upgrade safely using:
   bash scripts/upgrade-release.sh --to ${TAG}
EOF

BUNDLE_NAME="saraya-offline-release-${TAG}.tar.gz"
BUNDLE_PATH="${OUT_DIR}/${BUNDLE_NAME}"

echo "[3/4] Compressing archive: $BUNDLE_PATH"
tar -C "$WORK_DIR" -czf "$BUNDLE_PATH" .

echo "[4/4] Writing SHA-256 checksum..."
(cd "$OUT_DIR" && sha256sum "$BUNDLE_NAME" > "${BUNDLE_NAME}.sha256")

echo "DONE: Created $BUNDLE_PATH and ${BUNDLE_PATH}.sha256"
