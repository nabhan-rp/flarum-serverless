# Flarum Serverless

> **Deploy [Flarum v2.0.2](https://flarum.org/) on Cloudflare's serverless edge with One-Click Deploy and zero manual config files (`config.php`-less).**

Flarum Serverless adapts official **Flarum v2.0** (PHP 8.5) into a 100% stateless forum architecture backed by **Cloudflare D1** (SQLite), **Cloudflare R2** (assets & avatars), and **Cloudflare KV** (sessions & cache) — without modifying a single file inside `vendor/flarum/core`.

Choose between **two ready-to-deploy editions** in this repository:

| Feature | **Version 1: Cloudflare Containers** *(Recommended)* | **Version 2: Pure Workers (`php-wasm`)** *(Experimental)* |
| :--- | :--- | :--- |
| **Directory** | [`versions/cloudflare-containers`](./versions/cloudflare-containers) | [`versions/cloudflare-workers-wasm`](./versions/cloudflare-workers-wasm) |
| **Runtime** | PHP 8.5 + FrankenPHP inside Cloudflare Containers (scale-to-zero) | PHP 8.5 WebAssembly (`@workersphp/php-wasm-jspi`) in V8 Isolate + ZipFS |
| **Docker Required?** | Yes (built automatically by Cloudflare Workers Builds) | **No Docker container** |
| **PHP Extensions** | Full native extensions (`gd`, `intl`, `zip`, `exif`, `fileinfo`, `opcache`) | WASM-compiled subset (`pdo_cfd1`, `cfbindings`, `zlib`) |
| **Theme / LESS Compilation** | Dynamic runtime compilation in Admin Panel | Precompiled at build time into Workers Static Assets |
| **RAM / Billing** | `lite` (256 MiB) / `basic` (1 GiB), sleeps automatically after idle (`sleepAfter`). Requires Workers Paid (\$5/mo) | Strict 128 MB per V8 Isolate. Workers Paid (\$5/mo) recommended for CPU time |
| **One-Click Deploy** | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nabhan-rp/flarum-serverless/tree/main/versions/cloudflare-containers) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nabhan-rp/flarum-serverless/tree/main/versions/cloudflare-workers-wasm) |

---

## Architecture Overview

```mermaid
flowchart LR
    U[Visitor / Bot] --> W[Cloudflare Worker Edge]
    W -->|/assets/*| R2[(Cloudflare R2 + Edge Cache)]
    W -->|Guest GET Cache Hit| EC[(Workers Edge Cache)]
    W -->|Dynamic / Logged-in| RT{Selected Edition}
    RT -->|Version 1| C[Cloudflare Container\nPHP 8.5 + FrankenPHP\nScale-to-Zero]
    RT -->|Version 2| WASM[Pure V8 Isolate\nPHP 8.5 WASM + ZipFS]
    C -->|interceptOutboundHttp\nZero Credentials| GW[ResourceGateway\nWorkerEntrypoint]
    GW --> D1[(Cloudflare D1 SQL)]
    GW --> R2
    GW --> KV[(Cloudflare KV\nSessions & Cache)]
    WASM -->|JSPI pdo_cfd1 & cfbindings| D1
    WASM -->|cfbindings| R2
    WASM -->|cfbindings| KV
    CRON[Cloudflare Cron Trigger] -->|Checks D1 queue_jobs first| W
```

### Key Serverless Improvisations Built on Flarum v2.0 Official Packages

Leveraging modern architecture from [`github.com/orgs/flarum/repositories`](https://github.com/orgs/flarum/repositories) (`flarum/core ^2.0.0`):

1. **Zero-Config Boot (`ServerlessSite`):** Replaces mutable `config.php` on disk with automatic runtime config derived from Cloudflare bindings and request headers (`CF-Connecting-IP`, `X-Forwarded-Proto`).
2. **D1-Safe SQLite PDO Driver (`D1Pdo` + `D1Connection`):** Hooks directly into Flarum 2.0's native SQLite support (`whenSqlite()` / `SQLiteGrammar`) while absorbing raw `BEGIN TRANSACTION` / `COMMIT` statements disallowed by Cloudflare D1.
3. **Zero-Credential Binding Bridge (`interceptOutboundHttp`):** In Version 1, PHP calls `http://cf-bindings.internal/{d1,r2,kv,email}` intercepted inside Cloudflare's network by `ResourceGateway` — **zero Cloudflare API tokens or R2 S3 keys to configure**.
4. **R2 Asset & Avatar Driver (`R2FilesystemDriver`) + Edge Proxy:** Uses Flarum 2.0's `DatabaseVersioner` + Flysystem v3 to store `flarum-assets` and `flarum-avatars` in Cloudflare R2, served directly at the edge without waking PHP.
5. **Stateless KV Sessions & Cache (`KvSessionDriver` & `KvCacheStore`):** Login sessions and cache survive container sleep cycles and multi-isolate scaling.
6. **Guest Edge Caching (`GUEST_CACHE_TTL_SECONDS`):** Unauthenticated readers and search bots hit Cloudflare's Edge Cache, keeping the container asleep and keeping monthly costs minimal.
7. **Smart Cron Trigger (`scheduled()`):** Inspects D1 `queue_jobs` directly in the Worker before waking PHP, automatically driving Flarum 2.0's native `database` queue and `schedule:run` without keeping a 24/7 worker daemon running.
8. **1-Step Codeless Setup Wizard (`CodelessSetupHandler`):** First visit to an empty D1 database displays a clean setup screen asking only for **Forum Title** & **Admin Account** (or runs 100% headless via `FLARUM_AUTO_INSTALL=true`).
9. **Serverless Email Driver (`CloudflareEmailDriver`):** Routes transactional mail via Resend API (when `RESEND_API_KEY` secret is set) or structured JSON logging into Cloudflare Workers Logs.

---

## Quick Start (Clone via SSH & Interactive Selector)

Anyone can clone this repository and choose their preferred version interactively:

```bash
git clone git@github.com:nabhan-rp/flarum-serverless.git
cd flarum-serverless
./scripts/setup.sh
```

Or pick directly via CLI arguments:

```bash
# Version 1: Cloudflare Containers (local dev or deploy)
./scripts/setup.sh 1 dev
./scripts/setup.sh 1 deploy

# Version 2: Pure Cloudflare Workers php-wasm (local dev or deploy)
./scripts/setup.sh 2 dev
./scripts/setup.sh 2 deploy
```

### Repository Structure

```text
flarum-serverless/
├── LICENSE                             # MIT License (preserving Flarum Foundation copyright)
├── README.md
├── packages/
│   └── flarum-serverless-core/         # Single source of truth for the Flarum 2.0 PHP serverless bridge
├── scripts/
│   ├── setup.sh                        # Interactive version selector & installer CLI
│   └── sync-core.sh                    # Syncs packages/flarum-serverless-core into both standalone editions
└── versions/
    ├── cloudflare-containers/          # Standalone Version 1 (Cloudflare Containers + Workers + D1 + R2 + KV)
    └── cloudflare-workers-wasm/        # Standalone Version 2 (Pure Cloudflare Workers php-wasm + ZipFS + D1 + R2 + KV)
```

> **Contributor Note:** Edit shared PHP bridge classes inside `packages/flarum-serverless-core/`, then run `./scripts/sync-core.sh` so both standalone `versions/*` folders stay ready for independent One-Click Deploy.

---

## Installing Additional Flarum Extensions

Because serverless filesystems are immutable/ephemeral at runtime, installing extensions via Flarum's runtime GUI (`flarum/extension-manager`) does not persist across restarts. Instead:

1. Add any Flarum 2.0 extension to `flarum/composer.json` in your forked GitHub repository.
2. Push to `main` — **Cloudflare Workers Builds** automatically rebuilds and redeploys your forum with the new extension baked in!

---

## Roadmap

- [x] Cloudflare Containers + Workers + D1 + R2 + KV (One-Click Deploy)
- [x] Pure Cloudflare Workers (`php-wasm` + ZipFS) + D1 + R2 + KV (One-Click Deploy)
- [ ] Vercel Serverless PHP / Fluid Compute adapter
- [ ] Netlify / Railway / Google Cloud Run scale-to-zero templates

---

## License & Attribution

This project is open-source software licensed under the **[MIT License](./LICENSE)**.

Flarum is created and maintained by **Stichting Flarum (Flarum Foundation)** and contributors under the MIT License ([`github.com/orgs/flarum/repositories`](https://github.com/orgs/flarum/repositories)). All original Flarum copyright and license notices are preserved in [`LICENSE`](./LICENSE).
