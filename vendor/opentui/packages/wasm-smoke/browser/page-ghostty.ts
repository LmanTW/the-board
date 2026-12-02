import "./process-shim.ts"
import { init, Terminal } from "ghostty-web"
import { createWasmBackend } from "../../core/src/platform/ffi.wasm.ts"
import { createGhosttyStreams } from "./ghostty-streams.ts"

const status = document.getElementById("result")!
const host = document.getElementById("terminal")!
const log: string[] = []
try {
  await init()
  const terminal = new Terminal({ cols: 52, rows: 14, fontSize: 14 })
  terminal.open(host)
  ;(globalThis as any).__OPENTUI_FFI_BACKEND__ = await createWasmBackend({
    module: await (await fetch("/opentui.wasm")).arrayBuffer(),
  })
  const core = await import("../../core/src/index.ts")
  // Bun's bundle starts core's async module initialisers without awaiting every one of them (top-level await in
  // a cycle), so classes can still be undefined here. Wait until the ones this page uses exist.
  for (let attempt = 0; attempt < 200 && !(core.CliRenderer && core.BoxRenderable && core.InputRenderable); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  const { createCliRenderer, BoxRenderable, TextRenderable, InputRenderable } = core
  const streams = createGhosttyStreams(terminal as any)
  const renderer = await createCliRenderer({
    stdin: streams.stdin,
    stdout: streams.stdout,
    width: terminal.cols,
    height: terminal.rows,
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: "disabled",
    targetFps: 30,
    remote: true,
    externalOutputMode: "passthrough",
  })

  const frame = new BoxRenderable(renderer, {
    id: "frame",
    width: "100%",
    height: "100%",
    border: true,
    borderStyle: "rounded",
    title: " the board, in a browser ",
    flexDirection: "column",
    padding: 1,
  })
  frame.add(new TextRenderable(renderer, { id: "line", content: "OpenTUI on WebAssembly, drawn by ghostty-web." }))
  const input = new InputRenderable(renderer, { id: "input", placeholder: "Type here", height: 1, marginTop: 1 })
  input.on("enter", (value: string) => log.push(`submitted: ${value}`))
  frame.add(input)
  renderer.root.add(frame)
  input.focus()
  ;(globalThis as any).__trace = { ondata: [] as string[], stdin: [] as string[], textarea: !!terminal.textarea, focused: false }
  terminal.onData((data: string) => (globalThis as any).__trace.ondata.push(JSON.stringify(data)))
  streams.stdin.on("data", (chunk: Uint8Array) => (globalThis as any).__trace.stdin.push(JSON.stringify(new TextDecoder().decode(chunk))))
  ;(globalThis as any).__terminal = terminal
  ;(globalThis as any).__renderer = renderer

  // Let a couple of frames land, then read the screen back out of ghostty's own buffer.
  await new Promise((resolve) => setTimeout(resolve, 500))
  const readScreen = () => {
    const lines: string[] = []
    const buffer = terminal.buffer.active
    for (let row = 0; row < terminal.rows; row++) lines.push(buffer.getLine(row)?.translateToString(true) ?? "")
    return lines.join("\n")
  }
  ;(globalThis as any).__readScreen = readScreen
  status.textContent = "OK\n" + readScreen()
  document.title = "done-ok"
} catch (error) {
  status.textContent = "ERROR\n" + (error instanceof Error ? (error.stack ?? error.message) : String(error))
  document.title = "done-error"
}
