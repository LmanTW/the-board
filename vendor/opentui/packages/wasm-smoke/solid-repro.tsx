/** @jsxImportSource @opentui/solid */
// Minimal repro: which kind of signal update loses the renderer context?
import { testRender } from "../solid/index.ts"
import { createSignal, Show } from "solid-js"

const mode = process.argv[2] ?? "show"
const [on, setOn] = createSignal(true)
const [label, setLabel] = createSignal("a")

const App = () => (
  <box flexDirection="column">
    <text>{`label: ${label()}`}</text>
    <Show when={on()} fallback={<text>fallback</text>}>
      <text>shown</text>
    </Show>
  </box>
)

const setup = await testRender(() => <App />, { width: 30, height: 5 })
await setup.renderOnce()
console.log(setup.captureCharFrame().split("\n").slice(0, 3).join("\n"))
if (mode === "text") setLabel("b")
else setOn(false)
await setup.renderOnce()
console.log("--- after", mode)
console.log(setup.captureCharFrame().split("\n").slice(0, 3).join("\n"))
setup.renderer.destroy()
