// Board-style elements on the wasm backend: row layout, wrapped text (measure callback), scrollbox, input, mouse.
import { createWasmBackend } from "../core/src/platform/ffi.wasm.ts"

const wasmPath = new URL("../native/lib/wasm/opentui.wasm", import.meta.url)
process.env.OPENTUI_LIB_PATH = wasmPath.pathname
const backend = await createWasmBackend({
  module: await Bun.file(wasmPath).arrayBuffer(),
  onWrite: (fd, bytes) => process.stderr.write(`[wasm fd${fd}] ${new TextDecoder().decode(bytes)}`),
})
;(globalThis as any).__OPENTUI_FFI_BACKEND__ = backend

const { createTestRenderer } = await import("../core/src/testing.ts")
const core = await import("../core/src/index.ts")
const { BoxRenderable, TextRenderable, ScrollBoxRenderable, InputRenderable } = core

const { renderer, renderOnce, captureCharFrame, mockInput, mockMouse } = await createTestRenderer({ width: 44, height: 16 })

const header = new BoxRenderable(renderer, {
  id: "tabs",
  flexDirection: "row",
  gap: 1,
  border: ["bottom"],
  height: 2,
})
header.add(new TextRenderable(renderer, { id: "t1", content: "[ 1 PRs (3) ]" }))
header.add(new TextRenderable(renderer, { id: "t2", content: "[ 2 Questions ]" }))
header.add(new BoxRenderable(renderer, { id: "spacer", flexGrow: 1 }))
header.add(new TextRenderable(renderer, { id: "t3", content: "esc close" }))

const body = new ScrollBoxRenderable(renderer, { id: "scroll", flexGrow: 1, height: 8 })
const wrapped = new TextRenderable(renderer, {
  id: "wrapped",
  wrapMode: "word",
  width: 30,
  content: "A long note that has to wrap over several lines because it is wider than its box.",
})
body.add(wrapped)
for (let i = 1; i <= 12; i++) body.add(new TextRenderable(renderer, { id: `row${i}`, content: `row ${i}` }))

let submitted = ""
const input = new InputRenderable(renderer, { id: "input", placeholder: "Type an answer", height: 1 })
input.on("enter", (value: string) => (submitted = value))

renderer.root.add(header)
renderer.root.add(body)
renderer.root.add(input)
input.focus()
await renderOnce()
console.log("--- first frame")
console.log(captureCharFrame())

mockInput.typeText("hello")
await renderOnce()
mockInput.pressEnter()
await renderOnce()
console.log("--- after typing and enter; submitted =", JSON.stringify(submitted))

body.scrollTo(6)
await renderOnce()
console.log("--- scrolled to 6")
console.log(captureCharFrame().split("\n").slice(0, 12).join("\n"))

let clicked = false
header.onMouseUp = () => (clicked = true)
await mockMouse.click(3, 0)
await renderOnce()
console.log("--- header click received:", clicked)
console.log("wrapped height:", wrapped.height)
renderer.destroy()
