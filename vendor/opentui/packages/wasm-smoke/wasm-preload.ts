// Preload: installs the Solid JSX transform and the wasm FFI backend before @opentui/core is imported.
import "../solid/scripts/preload.ts"
import { createWasmBackend } from "../core/src/platform/ffi.wasm.ts"

const wasmPath = new URL("../native/lib/wasm/opentui.wasm", import.meta.url)
process.env.OPENTUI_LIB_PATH = wasmPath.pathname
;(globalThis as any).__OPENTUI_FFI_BACKEND__ = await createWasmBackend({
  module: await Bun.file(wasmPath).arrayBuffer(),
  onWrite: (fd, bytes) => process.stderr.write(`[wasm fd${fd}] ${new TextDecoder().decode(bytes)}`),
})
