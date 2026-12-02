/** @jsxImportSource @opentui/solid */
// The board's building blocks written in Solid, running on opentui.wasm.
import { testRender } from "../solid/index.ts"
import { createMemo, createSignal, For, Show } from "solid-js"

const TABS = [
  { id: "prs", label: "PRs", key: "1" },
  { id: "questions", label: "Questions", key: "2" },
  { id: "roadmap", label: "Roadmap", key: "3" },
]
const ROWS = ["wasm build lands", "binding works", "board view shared", "ghostty output"]

const [tab, setTab] = createSignal("prs")
const [cursor, setCursor] = createSignal(0)
const [opened, setOpened] = createSignal("")
const badge = createMemo(() => (tab() === "prs" ? ROWS.length : 0))

const App = () => (
  <box flexDirection="column" width="100%" height="100%" padding={1}>
    <box flexDirection="row" gap={1} border={["bottom"]} flexShrink={0}>
      <For each={TABS}>
        {(item) => (
          <box flexDirection="row" onMouseUp={() => setTab(item.id)}>
            <text fg={tab() === item.id ? "#4fc3f7" : "#888888"}>{`[ ${item.key} ${item.label}`}</text>
            <Show when={item.id === "prs" && badge() > 0}>
              <text fg="#ffb74d">{` (${badge()})`}</text>
            </Show>
            <text fg={tab() === item.id ? "#4fc3f7" : "#888888"}>{" ]"}</text>
          </box>
        )}
      </For>
    </box>
    <scrollbox flexGrow={1}>
      <Show when={tab() === "prs"} fallback={<text>no data on this tab</text>}>
        <box border borderStyle="rounded" title=" Waiting review " flexDirection="column" paddingLeft={1}>
          <For each={ROWS}>
            {(row, index) => (
              <box
                backgroundColor={cursor() === index() ? "#264f78" : undefined}
                onMouseOver={() => setCursor(index())}
                onMouseUp={() => setOpened(row)}
              >
                <text>{`#${index() + 1} ${row}`}</text>
              </box>
            )}
          </For>
        </box>
      </Show>
    </scrollbox>
    <text>{`opened: ${opened() || "-"}`}</text>
  </box>
)

const setup = await testRender(() => <App />, { width: 44, height: 14 })
await setup.renderOnce()
console.log("--- first frame")
console.log(setup.captureCharFrame())

setTab("questions")
await setup.renderOnce()
console.log("--- tab = questions (signal)")
console.log(setup.captureCharFrame().split("\n").slice(0, 4).join("\n"))

await setup.mockMouse.click(5, 1) // the "PRs" tab
await setup.renderOnce()
await setup.mockMouse.click(8, 7) // the third row
await setup.renderOnce()
console.log("--- after clicking the PRs tab and a row")
console.log(setup.captureCharFrame())
setup.renderer.destroy()
