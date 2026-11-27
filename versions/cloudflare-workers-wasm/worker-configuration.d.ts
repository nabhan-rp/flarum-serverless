// Ambient Worker bindings declaration — regenerate with `npm run types` (`wrangler types`).
interface Env {
  STATIC_ASSETS: Fetcher;
  DB: D1Database;
  R2: R2Bucket;
  KV: KVNamespace;

  GUEST_CACHE_TTL_SECONDS?: string;
  FLARUM_DEBUG?: string;
  FLARUM_URL?: string;
  FLARUM_AUTO_INSTALL?: string;
  FLARUM_TITLE?: string;
  FLARUM_ADMIN_USER?: string;
  FLARUM_ADMIN_EMAIL?: string;
  FLARUM_MAIL_FROM?: string;
  CF_R2_PUBLIC_URL?: string;

  FLARUM_ADMIN_PASSWORD?: string;
  RESEND_API_KEY?: string;
}
