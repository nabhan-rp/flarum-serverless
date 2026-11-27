-- Bootstrap metadata table created during Cloudflare One-Click Deploy.
CREATE TABLE IF NOT EXISTS _flarum_serverless_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO _flarum_serverless_meta (key, value)
VALUES ('edition', 'cloudflare-workers-wasm');
