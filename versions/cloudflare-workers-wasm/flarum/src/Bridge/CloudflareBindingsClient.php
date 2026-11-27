<?php

/*
 * This file is part of Flarum Serverless (based on Flarum, MIT License).
 *
 * For detailed copyright and license information, please view the
 * LICENSE file that was distributed with this source code.
 */

declare(strict_types=1);

namespace FlarumServerless\Bridge;

use RuntimeException;

/**
 * Unified bridge client for Cloudflare bindings (D1, R2, KV, Email).
 *
 * Supports three execution modes automatically detected from the environment:
 *  - `gateway`: Cloudflare Containers outbound HTTP intercept (`http://cf-bindings.internal`)
 *               requiring ZERO API tokens, account IDs, or S3 credentials.
 *  - `wasm`:    Pure Cloudflare Workers via `@workersphp/php-wasm-jspi` native `cfbindings`
 *               and `pdo_cfd1` C extensions (with graceful fallback to gateway if configured).
 *  - `local`:   Offline / local development fallback using local SQLite & filesystem.
 */
final class CloudflareBindingsClient
{
    public const MODE_GATEWAY = 'gateway';
    public const MODE_WASM = 'wasm';
    public const MODE_LOCAL = 'local';

    private readonly string $mode;
    private readonly string $gatewayBaseUrl;
    private readonly string $internalSecret;

    public function __construct(
        ?string $mode = null,
        ?string $gatewayBaseUrl = null,
        ?string $internalSecret = null
    ) {
        $this->mode = $mode ?? self::detectMode();
        $this->gatewayBaseUrl = rtrim(
            $gatewayBaseUrl ?? (getenv('CF_BINDINGS_GATEWAY_URL') ?: 'http://cf-bindings.internal'),
            '/'
        );
        $this->internalSecret = $internalSecret ?? (getenv('CF_INTERNAL_SECRET') ?: '');
    }

    public static function detectMode(): string
    {
        $configured = getenv('CF_BINDINGS_MODE');
        if (is_string($configured) && $configured !== '') {
            return strtolower($configured);
        }

        if (extension_loaded('cfbindings') || extension_loaded('pdo_cfd1')) {
            return self::MODE_WASM;
        }

        if (getenv('CF_BINDINGS_GATEWAY_URL') || getenv('CLOUDFLARE_DURABLE_OBJECT_ID')) {
            return self::MODE_GATEWAY;
        }

        return self::MODE_LOCAL;
    }

    public function getMode(): string
    {
        return $this->mode;
    }

    public function isGateway(): bool
    {
        return $this->mode === self::MODE_GATEWAY;
    }

    public function isWasm(): bool
    {
        return $this->mode === self::MODE_WASM;
    }

    public function isLocal(): bool
    {
        return $this->mode === self::MODE_LOCAL;
    }

    /**
     * Execute a single parameterized SQL query on Cloudflare D1.
     *
     * @param  array<int, mixed>  $params
     * @return array{results: array<int, array<string, mixed>>, meta: array<string, mixed>, success: bool}
     */
    public function d1Query(string $sql, array $params = []): array
    {
        if ($this->isWasm() && function_exists('cf_d1_query')) {
            /** @var array{results: array<int, array<string, mixed>>, meta: array<string, mixed>, success: bool} */
            return \cf_d1_query('DB', $sql, array_values($params));
        }

        $response = $this->gatewayJson('POST', '/d1/query', [
            'sql' => $sql,
            'params' => array_values($params),
        ]);

        if (($response['success'] ?? false) !== true) {
            throw new RuntimeException('Cloudflare D1 error: '.($response['error'] ?? 'Unknown error'));
        }

        return [
            'results' => $response['results'] ?? [],
            'meta' => $response['meta'] ?? [],
            'success' => true,
        ];
    }

    /**
     * Execute a batch of parameterized SQL queries atomically on Cloudflare D1.
     *
     * @param  array<int, array{sql: string, params: array<int, mixed>}>  $statements
     * @return array<int, array{results: array<int, array<string, mixed>>, meta: array<string, mixed>, success: bool}>
     */
    public function d1Batch(array $statements): array
    {
        if ($this->isWasm() && function_exists('cf_d1_batch')) {
            /** @var array<int, array{results: array<int, array<string, mixed>>, meta: array<string, mixed>, success: bool}> */
            return \cf_d1_batch('DB', $statements);
        }

        $response = $this->gatewayJson('POST', '/d1/batch', [
            'statements' => $statements,
        ]);

        if (($response['success'] ?? false) !== true) {
            throw new RuntimeException('Cloudflare D1 batch error: '.($response['error'] ?? 'Unknown error'));
        }

        return $response['results'] ?? [];
    }

    /**
     * Read a value from Cloudflare KV.
     */
    public function kvGet(string $key): ?string
    {
        if ($this->isWasm() && function_exists('cf_kv_get')) {
            $value = \cf_kv_get('KV', $key);

            return is_string($value) ? $value : null;
        }

        $res = $this->gatewayRaw('GET', '/kv/'.rawurlencode($key));

        return $res['status'] === 200 ? $res['body'] : null;
    }

    /**
     * Write a value to Cloudflare KV with optional TTL in seconds.
     */
    public function kvPut(string $key, string $value, ?int $expirationTtl = null): bool
    {
        // Cloudflare KV requires a minimum expirationTtl of 60 seconds when set.
        if ($expirationTtl !== null && $expirationTtl < 60) {
            $expirationTtl = 60;
        }

        if ($this->isWasm() && function_exists('cf_kv_put')) {
            return (bool) \cf_kv_put('KV', $key, $value, $expirationTtl);
        }

        $query = $expirationTtl !== null ? '?ttl='.$expirationTtl : '';
        $res = $this->gatewayRaw('PUT', '/kv/'.rawurlencode($key).$query, $value, [
            'Content-Type' => 'application/octet-stream',
        ]);

        return $res['status'] >= 200 && $res['status'] < 300;
    }

    /**
     * Delete a key from Cloudflare KV.
     */
    public function kvDelete(string $key): bool
    {
        if ($this->isWasm() && function_exists('cf_kv_delete')) {
            return (bool) \cf_kv_delete('KV', $key);
        }

        $res = $this->gatewayRaw('DELETE', '/kv/'.rawurlencode($key));

        return $res['status'] >= 200 && $res['status'] < 300;
    }

    /**
     * Delete all keys matching a prefix in Cloudflare KV.
     */
    public function kvFlushPrefix(string $prefix): bool
    {
        if ($this->isWasm() && function_exists('cf_kv_list') && function_exists('cf_kv_delete')) {
            $keys = \cf_kv_list('KV', $prefix);
            if (is_array($keys)) {
                foreach ($keys as $key) {
                    \cf_kv_delete('KV', (string) $key);
                }
            }

            return true;
        }

        $res = $this->gatewayJson('POST', '/kv-flush', ['prefix' => $prefix]);

        return ($res['success'] ?? false) === true;
    }

    /**
     * Retrieve object metadata from Cloudflare R2.
     *
     * @return array{key: string, size: int, uploaded: int, contentType: string}|null
     */
    public function r2Head(string $key): ?array
    {
        $normalized = ltrim($key, '/');

        if ($this->isWasm() && function_exists('cf_r2_head')) {
            $meta = \cf_r2_head('R2', $normalized);

            return is_array($meta) ? $meta : null;
        }

        $res = $this->gatewayRaw('HEAD', '/r2/object/'.$this->encodePath($normalized));
        if ($res['status'] !== 200) {
            return null;
        }

        return [
            'key' => $normalized,
            'size' => (int) ($res['headers']['content-length'] ?? 0),
            'uploaded' => (int) ($res['headers']['x-r2-uploaded'] ?? time()),
            'contentType' => $res['headers']['content-type'] ?? 'application/octet-stream',
        ];
    }

    /**
     * Read full object body from Cloudflare R2.
     */
    public function r2Get(string $key): ?string
    {
        $normalized = ltrim($key, '/');

        if ($this->isWasm() && function_exists('cf_r2_get')) {
            $body = \cf_r2_get('R2', $normalized);

            return is_string($body) ? $body : null;
        }

        $res = $this->gatewayRaw('GET', '/r2/object/'.$this->encodePath($normalized));

        return $res['status'] === 200 ? $res['body'] : null;
    }

    /**
     * Write object contents to Cloudflare R2.
     */
    public function r2Put(string $key, string $contents, string $contentType = 'application/octet-stream'): bool
    {
        $normalized = ltrim($key, '/');

        if ($this->isWasm() && function_exists('cf_r2_put')) {
            return (bool) \cf_r2_put('R2', $normalized, $contents, $contentType);
        }

        $res = $this->gatewayRaw('PUT', '/r2/object/'.$this->encodePath($normalized), $contents, [
            'Content-Type' => $contentType,
        ]);

        return $res['status'] >= 200 && $res['status'] < 300;
    }

    /**
     * Delete an object from Cloudflare R2.
     */
    public function r2Delete(string $key): bool
    {
        $normalized = ltrim($key, '/');

        if ($this->isWasm() && function_exists('cf_r2_delete')) {
            return (bool) \cf_r2_delete('R2', $normalized);
        }

        $res = $this->gatewayRaw('DELETE', '/r2/object/'.$this->encodePath($normalized));

        return $res['status'] >= 200 && $res['status'] < 300;
    }

    /**
     * List objects under a prefix in Cloudflare R2.
     *
     * @return array<int, array{key: string, size: int, uploaded: int, contentType: string}>
     */
    public function r2List(string $prefix = ''): array
    {
        $normalized = ltrim($prefix, '/');

        if ($this->isWasm() && function_exists('cf_r2_list')) {
            $items = \cf_r2_list('R2', $normalized);

            return is_array($items) ? $items : [];
        }

        $res = $this->gatewayJson('GET', '/r2/list?prefix='.rawurlencode($normalized));

        return $res['objects'] ?? [];
    }

    /**
     * Send transactional email via Worker email gateway (Cloudflare Email Service / Resend / webhook).
     *
     * @param  array{from: string, to: array<int, string>, subject: string, text?: string, html?: string, raw?: string}  $payload
     */
    public function sendEmail(array $payload): bool
    {
        if ($this->isWasm() && function_exists('cf_email_send')) {
            return (bool) \cf_email_send($payload);
        }

        $res = $this->gatewayJson('POST', '/email/send', $payload);

        return ($res['success'] ?? false) === true;
    }

    /**
     * @param  array<string, mixed>|null  $payload
     * @return array<string, mixed>
     */
    private function gatewayJson(string $method, string $path, ?array $payload = null): array
    {
        $body = $payload !== null ? json_encode($payload, JSON_THROW_ON_ERROR) : null;
        $headers = ['Accept' => 'application/json'];
        if ($body !== null) {
            $headers['Content-Type'] = 'application/json';
        }

        $res = $this->gatewayRaw($method, $path, $body, $headers);
        $decoded = json_decode($res['body'], true);

        if (! is_array($decoded)) {
            throw new RuntimeException(
                sprintf('Invalid JSON from Cloudflare bindings gateway (%s %s -> HTTP %d): %s', $method, $path, $res['status'], substr($res['body'], 0, 300))
            );
        }

        return $decoded;
    }

    /**
     * @param  array<string, string>  $headers
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    private function gatewayRaw(string $method, string $path, ?string $body = null, array $headers = []): array
    {
        $url = $this->gatewayBaseUrl.$path;

        if ($this->internalSecret !== '') {
            $headers['X-CF-Internal-Secret'] = $this->internalSecret;
        }

        if (function_exists('curl_init')) {
            return $this->curlRequest($method, $url, $body, $headers);
        }

        return $this->streamRequest($method, $url, $body, $headers);
    }

    /**
     * @param  array<string, string>  $headers
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    private function curlRequest(string $method, string $url, ?string $body, array $headers): array
    {
        $ch = curl_init($url);
        if ($ch === false) {
            throw new RuntimeException('Failed to initialize cURL for Cloudflare bindings gateway.');
        }

        $responseHeaders = [];
        $formattedHeaders = [];
        foreach ($headers as $name => $value) {
            $formattedHeaders[] = "{$name}: {$value}";
        }

        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => $formattedHeaders,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_NOBODY => $method === 'HEAD',
            CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$responseHeaders): int {
                $parts = explode(':', $headerLine, 2);
                if (count($parts) === 2) {
                    $responseHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
                }

                return strlen($headerLine);
            },
        ]);

        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }

        $result = curl_exec($ch);
        if ($result === false) {
            $err = curl_error($ch);
            curl_close($ch);
            throw new RuntimeException("Cloudflare bindings gateway request failed ({$method} {$url}): {$err}");
        }

        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        return [
            'status' => $status,
            'headers' => $responseHeaders,
            'body' => is_string($result) ? $result : '',
        ];
    }

    /**
     * @param  array<string, string>  $headers
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    private function streamRequest(string $method, string $url, ?string $body, array $headers): array
    {
        $headerLines = [];
        foreach ($headers as $name => $value) {
            $headerLines[] = "{$name}: {$value}";
        }

        $context = stream_context_create([
            'http' => [
                'method' => $method,
                'header' => implode("\r\n", $headerLines),
                'content' => $body ?? '',
                'ignore_errors' => true,
                'timeout' => 30,
            ],
        ]);

        $result = @file_get_contents($url, false, $context);
        if ($result === false) {
            throw new RuntimeException("Cloudflare bindings gateway stream request failed ({$method} {$url}).");
        }

        $status = 500;
        $responseHeaders = [];
        /** @var array<int, string> $rawHeaders */
        $rawHeaders = $http_response_header ?? [];

        foreach ($rawHeaders as $index => $line) {
            if ($index === 0 && preg_match('#HTTP/\S+\s+(\d+)#', $line, $m) === 1) {
                $status = (int) $m[1];
                continue;
            }
            $parts = explode(':', $line, 2);
            if (count($parts) === 2) {
                $responseHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
            }
        }

        return [
            'status' => $status,
            'headers' => $responseHeaders,
            'body' => $result,
        ];
    }

    private function encodePath(string $key): string
    {
        return implode('/', array_map('rawurlencode', explode('/', $key)));
    }
}
