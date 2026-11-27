# Flarum Serverless — Version 2: Pure Cloudflare Workers (`php-wasm` / V8 Isolate)

> **Experimental / Zero-Container Edge Edition** — Runs PHP 8.5 compiled to WebAssembly (`@workersphp/php-wasm-jspi` + `@workersphp/runtime`) directly inside Cloudflare Workers V8 isolates with lazy-mounted **ZipFS**, **Workers Static Assets**, **Cloudflare D1** (`pdo_cfd1`), **R2**, and **KV**. **No Docker container required!**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nabhan-rp/flarum-serverless/tree/main/versions/cloudflare-workers-wasm)

---

## How It Works Without Docker Containers

1. **PHP 8.5 WebAssembly with JSPI (`@workersphp/php-wasm-jspi`):**
   Executes Flarum v2.0 directly inside a V8 isolate. JavaScript Promise Integration (JSPI) bridges Cloudflare's async **D1**, **R2**, and **KV** bindings synchronously into PHP via `pdo_cfd1` and `cfbindings`.
2. **Build-Time Precompilation + ZipFS (`scripts/build-bundle.mjs`):**
   - Pre-compiles Flarum JS, CSS/LESS, and FontAwesome fonts into `dist-assets/` (served at 0 ms via **Workers Static Assets**).
   - Strips tests, docs, sourcemaps, and unused files from `vendor/` and packages the PHP runtime tree into `dist/flarum-app.zip` (mounted lazily with LRU eviction so it stays well below Cloudflare Workers' **64 MiB** limit).
3. **Edge Asset Proxy + Guest Edge Cache:**
   Static assets hit `STATIC_ASSETS`, user avatars hit **R2 + Edge Cache**, and guest reads hit Cloudflare's Edge Cache (`GUEST_CACHE_TTL_SECONDS=60`) without spinning up the PHP-WASM runtime at all.
4. **Codeless 1-Step Setup Wizard:**
   Open your Worker URL after deploy, enter **Forum Title** & **Admin Account** — zero database credentials or `config.php` files needed.

---

## Important Trade-Offs vs. Version 1 (Cloudflare Containers)

| Consideration | Pure Workers (`php-wasm`) |
| :--- | :--- |
| **Docker / Container Needed?** | **No** — runs purely on Cloudflare Workers |
| **Memory Ceiling** | Strict **128 MB per V8 Isolate** (shared by V8, WASM linear memory, and PHP heap) |
| **CPU Time** | Cloudflare Free Plan's **10 ms CPU limit** is too short for full Laravel/Flarum boot on cache misses; **Workers Paid (\$5/mo, up to 30s–5m CPU)** is strongly recommended for live traffic |
| **Dynamic LESS / Theme Editing** | Heavy `less.php` compilation can exceed 128 MB RAM; precompile CSS/JS during build (`scripts/precompile-flarum.php`) |
| **Best For** | Bleeding-edge experiments, ultra-lightweight edge forums, zero-container architecture |

> **Need 100% production stability, full GD/Zip/Intl extensions, and dynamic Admin LESS compilation?** Use [**Version 1: Cloudflare Containers**](../cloudflare-containers/README.md).

---

## One-Click Deployment & Local Build

### One-Click Deploy
Click the **Deploy to Cloudflare** button at the top of this page. Cloudflare will fork this directory, auto-provision D1 + R2 + KV, run `npm run build` (bundling ZipFS & assets), and deploy your Worker.

### Local Development / Manual CLI Deploy
Requirements: Node.js 20+, Composer (for installing `flarum/vendor`), and PHP 8.3+ (optional, for live build-time CSS/JS precompilation).

```bash
npm install
npm run build      # Strips vendor/, precompiles assets, creates dist/flarum-app.zip, typechecks
npm run dev        # Runs locally in Miniflare / Wrangler dev
npm run deploy     # Builds ZipFS, applies D1 bootstrap migration, deploys to Cloudflare Workers
```

## License

MIT License — preserves original Flarum copyright (Stichting Flarum / Toby Zerner). See root [LICENSE](../../LICENSE).
