#!/usr/bin/env node
/**
 * Builds a lean, lazy-mounted ZipFS archive (`dist/flarum-app.zip`) of Flarum v2.0.2
 * for Pure Cloudflare Workers (php-wasm / V8 Isolate), stripping tests, docs, sourcemaps,
 * and dev files so the Worker upload stays comfortably below Cloudflare's 64 MiB limit.
 *
 * Uses only built-in Node.js modules (`node:fs`, `node:path`, `node:zlib`, `node:child_process`).
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const flarumDir = path.join(rootDir, "flarum");
const distAssetsDir = path.join(rootDir, "dist-assets");
const zipOutputPath = path.join(distAssetsDir, "app.zip");

const STRIP_DIR_NAMES = new Set([
  ".git",
  ".github",
  "tests",
  "Tests",
  "test",
  "Test",
  "docs",
  "doc",
  "examples",
  "example",
  "benchmarks",
  "node_modules",
]);

const STRIP_EXTENSIONS = new Set([
  ".md",
  ".rst",
  ".map",
  ".ts",
  ".tsx",
  ".lock",
  ".dist",
  ".neon",
  ".xml",
]);

// --- Minimal spec-compliant ZIP writer using Node's native zlib.deflateRawSync ---
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const uncompressedSize = data.length;
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = compressed.length < uncompressedSize;
    const payload = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function shouldStrip(relPath, isDir) {
  const parts = relPath.split("/");
  const base = parts[parts.length - 1];

  if (isDir) {
    if (STRIP_DIR_NAMES.has(base)) return true;
    // Strip uncompiled frontend JS sources in vendor/flarum/*/js/src
    if (relPath.includes("/js/src")) return true;
    return false;
  }

  if (base === ".DS_Store" || base.startsWith(".php") || base === "phpunit.xml") return true;

  // Keep composer.json and installed.json inside vendor, strip other non-runtime metadata
  if (relPath.startsWith("vendor/")) {
    const ext = path.extname(base).toLowerCase();
    if (STRIP_EXTENSIONS.has(ext)) return true;
    // Webfonts are already served via Workers Static Assets (`dist-assets/assets/fonts`)
    if (relPath.includes("flarum/font-awesome/webfonts/")) return true;
  }

  return false;
}

function collectFiles(dir, prefix = "", out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      if (shouldStrip(rel, true)) continue;
      collectFiles(full, rel, out);
    } else if (entry.isFile()) {
      if (shouldStrip(rel, false)) continue;
      // `@workersphp/runtime` mounts `app.zip` root directly at `/app`
      out.push({ name: rel, data: fs.readFileSync(full) });
    }
  }
  return out;
}

// 1. Ensure vendor/ exists (run composer install if composer is available)
const vendorAutoload = path.join(flarumDir, "vendor", "autoload.php");
if (!fs.existsSync(vendorAutoload)) {
  console.log("[build-bundle] flarum/vendor not found — attempting `composer install --no-dev`...");
  const composerRes = spawnSync(
    "composer",
    ["install", "--no-dev", "--no-interaction", "--prefer-dist", "--optimize-autoloader"],
    { cwd: flarumDir, stdio: "inherit" }
  );
  if (composerRes.status !== 0) {
    console.warn(
      "[build-bundle] Warning: composer is not installed or failed. Building skeleton ZipFS without vendor/."
    );
  }
}

// 2. Precompile Flarum static assets & FontAwesome fonts into dist-assets/
fs.mkdirSync(distAssetsDir, { recursive: true });
const phpCheck = spawnSync("php", ["-v"], { stdio: "ignore" });
if (phpCheck.status === 0) {
  spawnSync("php", [path.join(__dirname, "precompile-flarum.php")], {
    cwd: rootDir,
    stdio: "inherit",
  });
}

// 3. Build stripped ZipFS archive directly into `dist-assets/app.zip` (served privately to worker via ASSETS)
const files = collectFiles(flarumDir);
const zipBuffer = createZipBuffer(files);
fs.writeFileSync(zipOutputPath, zipBuffer);

const sizeMiB = (zipBuffer.length / (1024 * 1024)).toFixed(2);
console.log(`[build-bundle] Packed ${files.length} files into dist-assets/app.zip (${sizeMiB} MiB)`);
if (zipBuffer.length > 48 * 1024 * 1024) {
  console.warn(
    `[build-bundle] WARNING: ZipFS size (${sizeMiB} MiB) plus php-wasm binary may approach Cloudflare Workers' 64 MiB uncompressed limit.`
  );
}
