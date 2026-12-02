/** @jsxImportSource @opentui/solid */
import "./process-shim.ts"
import { init, Terminal } from "ghostty-web"
import { createSignal, For, Show } from "solid-js"
import { createGhosttyStreams } from "./ghostty-streams.ts"

const status = document.getElementById("result")!
const step = (name: string) => { status.textContent = "step: " + name }
step("start")
try {
  step("ghostty init")
  await init()
  step("terminal open")
  const terminal = new Terminal({ cols: 52, rows: 14, fontSize: 14 })
  terminal.open(document.getElementById("terminal")!)
  step("import core")
  const core = await import("../../core/src/index.ts")
  for (let attempt = 0; attempt < 200 && !core.CliRenderer; attempt++) await new Promise((resolve) => setTimeout(resolve, 10))
  step("import solid")
  const { render } = await import("../../solid/index.ts")
  step("create renderer")
  const streams = createGhosttyStreams(terminal as any)
  const renderer = await core.createCliRenderer({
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

  step("render")
  const [tab, setTab] = createSignal("prs")
  const ROWS = ["wasm build lands", "binding works", "board view shared"]
  const [opened, setOpened] = createSignal("-")
  await render(
    () => (
      <box flexDirection="column" width="100%" height="100%" padding={1}>
        <box flexDirection="row" gap={1} border={["bottom"]} flexShrink={0}>
          <box onMouseUp={() => setTab("prs")}>
            <text fg={tab() === "prs" ? "#4fc3f7" : "#888888"}>[ 1 PRs ]</text>
          </box>
          <box onMouseUp={() => setTab("roadmap")}>
            <text fg={tab() === "roadmap" ? "#4fc3f7" : "#888888"}>[ 2 Roadmap ]</text>
          </box>
        </box>
        <Show when={tab() === "prs"} fallback={<text>roadmap tab</text>}>
          <box border borderStyle="rounded" title=" Waiting review ">
            <For each={ROWS}>
              {(row, index) => (
                <box onMouseUp={() => setOpened(row)}>
                  <text>{`#${index() + 1} ${row}`}</text>
                </box>
              )}
            </For>
          </box>
        </Show>
        <text>{`opened: ${opened()}`}</text>
      </box>
    ),
    renderer,
  )
  ;(globalThis as any).__setTab = setTab
  ;(globalThis as any).__readScreen = () => {
    const lines: string[] = []
    for (let row = 0; row < terminal.rows; row++) lines.push(terminal.buffer.active.getLine(row)?.translateToString(true) ?? "")
    return lines.join("\n")
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
  status.textContent = "OK\n" + (globalThis as any).__readScreen()
  document.title = "done-ok"
} catch (error) {
  status.textContent = "ERROR\n" + (error instanceof Error ? (error.stack ?? error.message) : String(error))
  document.title = "done-error"
}
