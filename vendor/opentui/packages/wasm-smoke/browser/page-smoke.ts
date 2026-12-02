import "./process-shim.ts"
// Runs in the browser: core on opentui.wasm renders board-style elements into a test renderer, and the page
// prints the frame. Success or the error goes to #result so a headless run can read it from the DOM.
import { createWasmBackend } from "../../core/src/platform/ffi.wasm.ts"

const out = document.getElementById("result")!
try {
  ;(globalThis as any).__OPENTUI_FFI_BACKEND__ = await createWasmBackend({
    module: await (await fetch("/opentui.wasm")).arrayBuffer(),
  })
  const { createTestRenderer } = await import("../../core/src/testing.ts")
  const { BoxRenderable, TextRenderable, ScrollBoxRenderable, InputRenderable } = await import("../../core/src/index.ts")

  const { renderer, renderOnce, captureCharFrame, mockInput } = await createTestRenderer({ width: 44, height: 12 })
  const header = new BoxRenderable(renderer, { id: "tabs", flexDirection: "row", gap: 1, border: ["bottom"], height: 2 })
  header.add(new TextRenderable(renderer, { id: "t1", content: "[ 1 PRs (3) ]" }))
  header.add(new BoxRenderable(renderer, { id: "spacer", flexGrow: 1 }))
  header.add(new TextRenderable(renderer, { id: "t3", content: "esc close" }))
  const body = new ScrollBoxRenderable(renderer, { id: "scroll", flexGrow: 1 })
  body.add(
    new TextRenderable(renderer, {
      id: "wrapped",
      wrapMode: "word",
      width: 30,
      content: "Running in a browser tab: this note wraps through the wasm measure callback.",
    }),
  )
  const input = new InputRenderable(renderer, { id: "input", placeholder: "Type an answer", height: 1 })
  renderer.root.add(header)
  renderer.root.add(body)
  renderer.root.add(input)
  input.focus()
  mockInput.typeText("hi from chromium")
  await renderOnce()
  out.textContent = "OK\n" + captureCharFrame()
} catch (error) {
  out.textContent = "ERROR\n" + (error instanceof Error ? (error.stack ?? error.message) : String(error))
}
document.title = out.textContent!.startsWith("OK") ? "done-ok" : "done-error"
