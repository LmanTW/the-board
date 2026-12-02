import { createWasmBackend } from "../core/src/platform/ffi.wasm.ts"
;(globalThis as any).__OPENTUI_FFI_BACKEND__ = await createWasmBackend({ module: await (await fetch("/opentui.wasm")).arrayBuffer() })
const core = await import("../core/src/index.ts")
console.log(Object.keys(core).length)
