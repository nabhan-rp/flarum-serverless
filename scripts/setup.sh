#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "================================================================"
echo "  Flarum Serverless (v2.0.2) — Interactive Setup & Deploy CLI"
echo "================================================================"
echo ""
echo "Pilih versi runtime Cloudflare yang ingin digunakan:"
echo ""
echo "  [1] Cloudflare Containers + Workers + D1 + R2 + KV"
echo "      (Rekomendasi Produksi: PHP 8.5 + FrankenPHP, full ekstensi,"
echo "       kompilasi LESS dinamis, scale-to-zero. Butuh Workers Paid \$5/bln)"
echo ""
echo "  [2] Pure Cloudflare Workers (php-wasm / V8 Isolate) + D1 + R2 + KV"
echo "      (Eksperimental: Tanpa Docker Container, PHP 8.5 WebAssembly"
echo "       + ZipFS + aset precompile)"
echo ""

CHOICE="${1:-}"
if [[ -z "${CHOICE}" ]]; then
  read -r -p "Masukkan pilihan [1/2]: " CHOICE
fi

case "${CHOICE}" in
  1|containers|cloudflare-containers)
    EDITION="cloudflare-containers"
    ;;
  2|wasm|workers|cloudflare-workers-wasm)
    EDITION="cloudflare-workers-wasm"
    ;;
  *)
    echo "Pilihan tidak valid: '${CHOICE}'. Gunakan 1 atau 2."
    exit 1
    ;;
esac

TARGET_DIR="${ROOT_DIR}/versions/${EDITION}"
echo ""
echo "-> Memilih edisi: ${EDITION}"

# Ensure PHP serverless core is synced into the chosen standalone edition
bash "${ROOT_DIR}/scripts/sync-core.sh"

# If Pure Workers WASM and a local unpacked Flarum vendor/ exists, offer fast offline reuse
if [[ "${EDITION}" == "cloudflare-workers-wasm" && ! -d "${TARGET_DIR}/flarum/vendor" ]]; then
  LOCAL_FLARUM_VENDOR="${ROOT_DIR}/flarum-v2.0.2-php8.5/vendor"
  if [[ -d "${LOCAL_FLARUM_VENDOR}" ]]; then
    echo "-> Mendeteksi vendor/ Flarum lokal di flarum-v2.0.2-php8.5/vendor — menyalin untuk build cepat..."
    cp -R "${LOCAL_FLARUM_VENDOR}" "${TARGET_DIR}/flarum/vendor"
  fi
fi

echo ""
echo "Pilih aksi yang ingin dijalankan:"
echo "  [1] Install dependencies & jalankan local dev (wrangler dev)"
echo "  [2] Install dependencies & deploy langsung ke Cloudflare (wrangler deploy)"
echo "  [3] Install dependencies saja (tanpa menjalankan dev/deploy)"
echo ""

ACTION="${2:-}"
if [[ -z "${ACTION}" ]]; then
  read -r -p "Masukkan aksi [1/2/3]: " ACTION
fi

cd "${TARGET_DIR}"
npm install

case "${ACTION}" in
  1|dev)
    npm run dev
    ;;
  2|deploy)
    npm run deploy
    ;;
  3|install)
    echo ""
    echo "Selesai! Anda bisa menjalankan dev atau deploy kapan saja di:"
    echo "  cd versions/${EDITION} && npm run dev"
    echo "  cd versions/${EDITION} && npm run deploy"
    ;;
  *)
    echo "Aksi tidak valid: '${ACTION}'."
    exit 1
    ;;
esac
