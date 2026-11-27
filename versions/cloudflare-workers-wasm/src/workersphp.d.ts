// Type declarations for php-wasm Workers runtime & binary ZipFS asset imports.
declare module "*.zip" {
  const data: ArrayBuffer;
  export default data;
}

declare module "@workersphp/php-wasm-jspi" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}

declare module "@workersphp/runtime" {
  export interface WorkersPhpRuntimeOptions {
    wasmModule: WebAssembly.Module;
    zipFs?: ArrayBuffer;
    bindings?: Record<string, unknown>;
    env?: Record<string, string>;
    documentRoot?: string;
  }

  export interface HandleRequestOptions {
    documentRoot?: string;
    entrypoint?: string;
    env?: Record<string, string>;
  }

  export class WorkersPhpRuntime {
    constructor(options: WorkersPhpRuntimeOptions);
    handleRequest(request: Request, options?: HandleRequestOptions): Promise<Response>;
  }
}
