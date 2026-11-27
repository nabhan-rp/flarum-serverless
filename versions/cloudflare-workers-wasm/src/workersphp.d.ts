// Type declarations matching `@workersphp/runtime@0.1.0` and `@workersphp/php-wasm-jspi@0.1.0`.
declare module "@workersphp/php-wasm-jspi/php8.5-web.mjs" {
  const loader: unknown;
  export default loader;
}

declare module "@workersphp/php-wasm-jspi/php8.5-web.mjs.wasm" {
  const wasm: WebAssembly.Module;
  export default wasm;
}

declare module "@workersphp/runtime/src/phpbase/PhpBase.mjs" {
  export class PhpBase {
    constructor(loader: Promise<unknown>, args?: Record<string, unknown>);
  }
}

declare module "@workersphp/runtime" {
  export interface PhpAdapter {
    name: string;
    docroot: string;
    prepareBoot: (ctx: { FS: unknown; env: Record<string, unknown>; encoder: TextEncoder }) => void | Promise<void>;
    needsWarmup: (zipfs: unknown) => boolean;
    warmupScript: string | null;
    secrets: (env: Record<string, unknown>) => Record<string, unknown>;
    requestScript: (meta: Record<string, unknown>) => string;
    jobScript: ((meta: Record<string, unknown>) => string) | null;
    scheduleScript: ((meta: Record<string, unknown>) => string) | null;
    rewriteAssetRequest?: (url: URL, request: Request) => Request | null;
  }

  export interface CreatePhpWorkerOptions {
    loader: unknown;
    wasm: WebAssembly.Module;
    adapter: PhpAdapter;
    zipAsset?: string;
    appFiles?: Record<string, string | Uint8Array>;
    PhpBaseClass: unknown;
    phpBindings?: (env: Record<string, unknown>) => Record<string, unknown>;
    ini?: string;
    onMail?: (env: Record<string, unknown>, messages: unknown[]) => Promise<void> | void;
    onQueue?: (env: Record<string, unknown>, jobs: unknown[]) => Promise<void> | void;
    broadcastBinding?: string;
    r2Binding?: string;
    kvBinding?: string;
    cacheHubBinding?: string;
    websocketPrefix?: string;
    r2PublicPrefix?: string;
  }

  export function vanillaAdapter(options?: { docroot?: string; entrypoint?: string }): PhpAdapter;
  export function createPhpWorker(options: CreatePhpWorkerOptions): {
    fetch: (request: Request, env: unknown, ctx: ExecutionContext) => Promise<Response>;
    scheduled?: (event: ScheduledController, env: unknown) => Promise<void>;
  };
}
