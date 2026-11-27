#!/usr/bin/env bash
set -euo pipefail

# Syncs the shared Flarum v2.0 Serverless PHP bridge (`packages/flarum-serverless-core`)
# into both standalone editions (`versions/cloudflare-containers/flarum` and
# `versions/cloudflare-workers-wasm/flarum`) so each folder works independently
# with Cloudflare's One-Click "Deploy to Cloudflare" subdirectory fork flow.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="${ROOT_DIR}/packages/flarum-serverless-core"

TARGETS=(
  "${ROOT_DIR}/versions/cloudflare-containers/flarum"
  "${ROOT_DIR}/versions/cloudflare-workers-wasm/flarum"
)

for TARGET in "${TARGETS[@]}"; do
  mkdir -p "${TARGET}"
  # Remove old synced PHP source files while preserving any local vendor/
  rm -rf "${TARGET}/src" "${TARGET}/public"
  cp -R "${SRC_DIR}/src" "${TARGET}/src"
  cp -R "${SRC_DIR}/public" "${TARGET}/public"
  cp "${SRC_DIR}/composer.json" "${TARGET}/composer.json"
  cp "${SRC_DIR}/site.php" "${TARGET}/site.php"
  cp "${SRC_DIR}/extend.php" "${TARGET}/extend.php"
  cp "${SRC_DIR}/flarum" "${TARGET}/flarum"
  chmod +x "${TARGET}/flarum"
  echo "[sync-core] Synced -> ${TARGET#${ROOT_DIR}/}"
done

echo "[sync-core] Done! Both editions are self-contained and ready for One-Click Deploy."
