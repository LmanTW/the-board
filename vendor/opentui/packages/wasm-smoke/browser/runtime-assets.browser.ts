// Browser replacement for #opentui/runtime-assets: the native library is the wasm module the page loaded, and
// tree-sitter assets are not available (the board falls back to plain text for code and markdown).
export function resolveDefaultParserAsset(_relativePath: string, fallbackPath: URL): Promise<string> {
  return Promise.resolve(String(fallbackPath))
}

export function resolveDefaultTreeSitterWorkerPath(fallbackPath: URL): string {
  return String(fallbackPath)
}

export function resolveTreeSitterWasm(): Promise<string> {
  return Promise.resolve("")
}

// Synchronous on purpose: core calls it in a top-level await, which esbuild turns into a deadlock-prone async module.
export function resolveNativeLibraryPath(): string {
  // zig.ts only checks that the path exists; the wasm backend ignores it.
  return "opentui.wasm"
}
