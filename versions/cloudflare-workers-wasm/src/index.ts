/*
 * Flarum Serverless — Version 2: Pure Cloudflare Workers (php-wasm / V8 Isolate)
 * Powered by `@workersphp/runtime@0.1.0` + `@workersphp/php-wasm-jspi@0.1.0` (PHP 8.5.2 WASM).
 * No Docker Container required! Uses ZipFS, `pdo_cfd1` (D1), `cfbindings` (R2 & KV),
 * Workers Static Assets, and Guest Edge Caching.
 *
 * Licensed under the MIT License. Based on Flarum (https://flarum.org/).
 */

import { createPhpWorker, vanillaAdapter } from "@workersphp/runtime";
import loader from "@workersphp/php-wasm-jspi/php8.5-web.mjs";
import wasm from "@workersphp/php-wasm-jspi/php8.5-web.mjs.wasm";
import { PhpBase } from "@workersphp/runtime/src/phpbase/PhpBase.mjs";

interface OutboxEmail {
  from?: string;
  to?: string[];
  subject?: string;
  html?: string;
  text?: string;
}

let internalCronSecret: string | null = null;
function getInternalCronSecret(): string {
  internalCronSecret ??= crypto.randomUUID();
  return internalCronSecret;
}

/**
 * Custom Flarum adapter wrapping `vanillaAdapter` to inject Cloudflare env vars into PHP
 * (`CF_BINDINGS_MODE=wasm`, `FLARUM_URL`, `FLARUM_AUTO_INSTALL`, etc.) cleanly on every run.
 */
const baseAdapter = vanillaAdapter({
  docroot: "/app/public",
  entrypoint: "index.php",
});

const flarumWasmAdapter = {
  ...baseAdapter,
  name: "flarum-serverless",
  secrets(env: Record<string, unknown>) {
    return {
      CF_BINDINGS_MODE: "wasm",
      CF_INTERNAL_SECRET: getInternalCronSecret(),
      FLARUM_DEBUG: String(env.FLARUM_DEBUG ?? "false"),
      FLARUM_AUTO_INSTALL: String(env.FLARUM_AUTO_INSTALL ?? "false"),
      FLARUM_URL: String(env.FLARUM_URL ?? ""),
      FLARUM_TITLE: String(env.FLARUM_TITLE ?? ""),
      FLARUM_ADMIN_USER: String(env.FLARUM_ADMIN_USER ?? ""),
      FLARUM_ADMIN_EMAIL: String(env.FLARUM_ADMIN_EMAIL ?? ""),
      FLARUM_ADMIN_PASSWORD: String(env.FLARUM_ADMIN_PASSWORD ?? ""),
      FLARUM_MAIL_FROM: String(env.FLARUM_MAIL_FROM ?? ""),
      CF_R2_PUBLIC_URL: String(env.CF_R2_PUBLIC_URL ?? ""),
    };
  },
  requestScript(meta: Record<string, unknown>) {
    const secrets = (meta.secrets ?? {}) as Record<string, string>;
    const envBoot = Object.entries(secrets)
      .filter(([, v]) => v !== "")
      .map(([k, v]) => `putenv(${JSON.stringify(`${k}=${v}`)});`)
      .join("\n");

    const baseScript = baseAdapter.requestScript(meta);
    return baseScript.replace("<?php\n", `<?php\n${envBoot}\n`);
  },
};

const phpWorker = createPhpWorker({
  loader,
  wasm,
  PhpBaseClass: PhpBase,
  adapter: flarumWasmAdapter,
  zipAsset: "app.zip",
  // Wire Cloudflare D1 into PHP 8.5's native `pdo_cfd1` extension (`new PDO('cfd1:DB')`)
  phpBindings: (env) => ({
    cfd1: {
      DB: env.DB,
    },
  }),
  // Wire Cloudflare R2 & KV into PHP 8.5's native `cf_bindings_call()` bridge
  r2Binding: "R2",
  kvBinding: "KV",
  r2PublicPrefix: "/assets/",
  ini: "memory_limit=96M\ndisplay_errors=0\n",
  async onMail(rawEnv, messages) {
    const env = rawEnv as unknown as Env;
    for (const msg of messages as OutboxEmail[]) {
      if (env.RESEND_API_KEY && msg.from && msg.to?.length) {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: msg.from,
            to: msg.to,
            subject: msg.subject ?? "Notification",
            html: msg.html || undefined,
            text: msg.text || undefined,
          }),
        });
        if (!res.ok) {
          console.error(JSON.stringify({ event: "wasm_email_failed", status: res.status }));
        }
      } else {
        console.log(JSON.stringify({ event: "wasm_email_logged", from: msg.from, to: msg.to, subject: msg.subject }));
      }
    }
  },
});

function isGuestCacheable(request: Request, url: URL): boolean {
  if (request.method !== "GET") return false;
  if (url.pathname.startsWith("/admin") || url.pathname.startsWith("/_cf_internal")) return false;
  const cookie = request.headers.get("Cookie") ?? "";
  if (cookie.includes("flarum_session=") || cookie.includes("flarum_remember=")) return false;
  if (request.headers.has("Authorization")) return false;
  return true;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Block external calls to internal endpoints and private zip bundles.
    if (url.pathname.startsWith("/_cf_internal/") || url.pathname.toLowerCase().endsWith(".zip")) {
      return new Response("Forbidden", { status: 403 });
    }

    // 1. Guest Edge Cache (reduces PHP-WASM CPU usage to near zero for public readers & crawlers)
    const guestTtl = Math.max(0, Number.parseInt(env.GUEST_CACHE_TTL_SECONDS ?? "60", 10) || 0);
    const cacheable = guestTtl > 0 && isGuestCacheable(request, url);

    if (cacheable) {
      const cached = await caches.default.match(request);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("X-Flarum-Edge", "guest-cache-hit");
        return new Response(cached.body, { status: cached.status, headers: hitHeaders });
      }
    }

    // 2. Delegate to `@workersphp/runtime` (serves R2 `/assets/*`, Static Assets, or PHP 8.5 WASM)
    const response = await phpWorker.fetch(request, env, ctx);

    if (
      cacheable &&
      response.status === 200 &&
      !response.headers.has("Set-Cookie") &&
      !(response.headers.get("Cache-Control") ?? "").includes("no-store")
    ) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", `public, s-maxage=${guestTtl}, stale-while-revalidate=${guestTtl * 2}`);
      headers.set("X-Flarum-Edge", "wasm-origin");
      const toCache = new Response(response.body, { status: response.status, headers });
      ctx.waitUntil(caches.default.put(request, toCache.clone()));
      return toCache;
    }

    return response;
  },

  /**
   * Smart Cron Trigger: checks D1 `queue_jobs` directly before spinning up PHP-WASM.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    let pendingJobs = 0;
    try {
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS pending FROM queue_jobs WHERE available_at <= unixepoch()"
      ).first<{ pending: number }>();
      pendingJobs = Number(row?.pending ?? 0);
    } catch {
      return;
    }

    const isHourlyMaintenance = new Date(controller.scheduledTime).getUTCMinutes() === 0;
    if (pendingJobs === 0 && !isHourlyMaintenance) {
      console.log(JSON.stringify({ event: "wasm_cron_skipped_idle", pendingJobs }));
      return;
    }

    const originUrl = env.FLARUM_URL || "https://flarum.internal";
    const cronReq = new Request(`${originUrl}/_cf_internal/cron`, {
      method: "POST",
      headers: { "X-CF-Internal-Secret": getInternalCronSecret() },
    });

    const res = await phpWorker.fetch(cronReq, env, ctx);
    console.log(JSON.stringify({ event: "wasm_cron_completed", status: res.status, pendingJobs }));
  },
} satisfies ExportedHandler<Env>;
