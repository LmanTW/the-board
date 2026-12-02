// Runs @opentui/core's real renderer on opentui.wasm: the wasm FFI backend replaces bun:ffi.
import { createWasmBackend } from "../core/src/platform/ffi.wasm.ts"

const wasmPath = new URL("../native/lib/wasm/opentui.wasm", import.meta.url)
// core resolves a native library path at import; the wasm file satisfies that check and the backend ignores it.
process.env.OPENTUI_LIB_PATH = wasmPath.pathname
const backend = await createWasmBackend({
  module: await Bun.file(wasmPath).arrayBuffer(),
  onWrite: (fd, bytes) => process.stderr.write(`[wasm fd${fd}] ${new TextDecoder().decode(bytes)}`),
})
;(globalThis as any).__OPENTUI_FFI_BACKEND__ = backend

const { createTestRenderer } = await import("../core/src/testing.ts")
const { BoxRenderable, TextRenderable } = await import("../core/src/index.ts")

const { renderer, renderOnce, captureCharFrame } = await createTestRenderer({ width: 32, height: 6 })
const box = new BoxRenderable(renderer, {
  id: "box",
  width: 30,
  height: 4,
  border: true,
  borderStyle: "rounded",
  title: " core on wasm ",
})
box.add(new TextRenderable(renderer, { id: "label", content: "Flexbox + text via wasm" }))
renderer.root.add(box)
await renderOnce()
console.log(captureCharFrame())
renderer.destroy()
