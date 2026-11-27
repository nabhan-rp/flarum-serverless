/*
 * Flarum Serverless — Version 2: Pure Cloudflare Workers (php-wasm / V8 Isolate)
 * No Docker Container required! Runs PHP 8.5 via WebAssembly (JSPI) + ZipFS + D1 + R2 + KV.
 * Licensed under the MIT License. Based on Flarum (https://flarum.org/).
 */

import { WorkersPhpRuntime } from "@workersphp/runtime";
import phpWasmModule from "@workersphp/php-wasm-jspi";
import flarumAppZip from "../dist/flarum-app.zip";

let cachedRuntime: WorkersPhpRuntime | null = null;
const INTERNAL_CRON_SECRET = crypto.randomUUID();

function getPhpRuntime(env: Env, originUrl: string): WorkersPhpRuntime {
  if (!cachedRuntime) {
    const phpEnv: Record<string, string> = {
      CF_BINDINGS_MODE: "wasm",
      CF_INTERNAL_SECRET: INTERNAL_CRON_SECRET,
      FLARUM_URL: env.FLARUM_URL || originUrl,
      FLARUM_DEBUG: env.FLARUM_DEBUG ?? "false",
      FLARUM_AUTO_INSTALL: env.FLARUM_AUTO_INSTALL ?? "false",
    };

    if (env.FLARUM_TITLE) phpEnv.FLARUM_TITLE = env.FLARUM_TITLE;
    if (env.FLARUM_ADMIN_USER) phpEnv.FLARUM_ADMIN_USER = env.FLARUM_ADMIN_USER;
    if (env.FLARUM_ADMIN_EMAIL) phpEnv.FLARUM_ADMIN_EMAIL = env.FLARUM_ADMIN_EMAIL;
    if (env.FLARUM_ADMIN_PASSWORD) phpEnv.FLARUM_ADMIN_PASSWORD = env.FLARUM_ADMIN_PASSWORD;
    if (env.FLARUM_MAIL_FROM) phpEnv.FLARUM_MAIL_FROM = env.FLARUM_MAIL_FROM;
    if (env.CF_R2_PUBLIC_URL) phpEnv.CF_R2_PUBLIC_URL = env.CF_R2_PUBLIC_URL;

    cachedRuntime = new WorkersPhpRuntime({
      wasmModule: phpWasmModule,
      zipFs: flarumAppZip,
      documentRoot: "/app/public",
      bindings: {
        DB: env.DB,
        R2: env.R2,
        KV: env.KV,
      },
      env: phpEnv,
    });
  }

  return cachedRuntime;
}

/**
 * 1. Try precompiled Workers Static Assets (JS, CSS, FontAwesome).
 * 2. Fallback to Cloudflare R2 for runtime-uploaded avatars & custom assets.
 */
async function tryServeEdgeAsset(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;

  const url = new URL(request.url);
  if (!url.pathname.startsWith("/assets/")) return null;

  // Try precompiled Workers Static Assets first (0ms edge hit, zero WASM boot).
  if (env.STATIC_ASSETS) {
    const staticRes = await env.STATIC_ASSETS.fetch(request);
    if (staticRes.status !== 404) {
      const headers = new Headers(staticRes.headers);
      headers.set("X-Flarum-Edge", "static-asset-hit");
      return new Response(staticRes.body, { status: staticRes.status, headers });
    }
  }

  // Fallback to Cloudflare R2 (user avatars, logos, dynamically compiled CSS).
  const cache = caches.default;
  const cached = await cache.match(request);
  if (cached) return cached;

  const key = decodeURIComponent(url.pathname.slice(1));
  const object = await env.R2.get(key);
  if (!object) return null;

  const isVersioned = url.searchParams.has("v") || /-[a-f0-9]{8}\.(js|css)$/.test(url.pathname);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set(
    "Cache-Control",
    isVersioned ? "public, max-age=31536000, immutable" : "public, max-age=3600, stale-while-revalidate=86400"
  );
  headers.set("X-Flarum-Edge", "r2-hit");

  const response = new Response(request.method === "HEAD" ? null : object.body, {
    status: 200,
    headers,
  });

  ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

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

    if (url.pathname.startsWith("/_cf_internal/")) {
      return new Response("Forbidden", { status: 403 });
    }

    // 1. Precompiled Static Assets & R2 Avatars (zero PHP-WASM execution!)
    const edgeAsset = await tryServeEdgeAsset(request, env, ctx);
    if (edgeAsset) return edgeAsset;

    // 2. Guest Edge Cache (reduces WASM CPU usage to near zero for public readers & crawlers)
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

    // 3. Execute Flarum v2.0 inside the resident PHP 8.5 WebAssembly V8 isolate.
    const originUrl = `${url.protocol}//${url.host}`;
    const runtime = getPhpRuntime(env, originUrl);
    const response = await runtime.handleRequest(request, {
      documentRoot: "/app/public",
      entrypoint: "index.php",
      env: {
        FLARUM_URL: env.FLARUM_URL || originUrl,
      },
    });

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
   * Smart Cron Trigger: queries D1 directly before spinning up PHP-WASM.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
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
    const runtime = getPhpRuntime(env, originUrl);
    const cronReq = new Request(`${originUrl}/_cf_internal/cron`, {
      method: "POST",
      headers: { "X-CF-Internal-Secret": INTERNAL_CRON_SECRET },
    });

    const res = await runtime.handleRequest(cronReq, {
      documentRoot: "/app/public",
      entrypoint: "index.php",
    });

    console.log(JSON.stringify({ event: "wasm_cron_completed", status: res.status, pendingJobs }));
  },
} satisfies ExportedHandler<Env>;
