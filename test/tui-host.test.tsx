/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { Board } from "../src/view/Board.tsx"
import { createTuiHost } from "../src/tui-host.tsx"
import { emptySnapshot } from "../src/board.ts"

const c = (hex: string) => RGBA.fromHex(hex)
const tone = (hex: string) => ({ base: c(hex) })

/** Just enough of OpenCode's TUI context for the host. Its keymap checks a layer the way OpenCode does: the factory runs at once. */
function fakeContext(width = 100, height = 30) {
  const calls = { toasts: [] as string[], layers: [] as { mode?: string; priority?: number; ids: string[] }[], navigated: [] as unknown[], copied: [] as string[], dialogs: [] as string[] }
  const listeners = new Map<string, Set<(...args: any[]) => void>>()
  const snapshot = { ...emptySnapshot, tasks: [{ id: "a", title: "A task", status: "working", parent: null, note: "", sessionID: null, archived: false, agent: null, createdAt: 1, updatedAt: 1 }] }
  const rpc = { list: async () => snapshot, remove: async () => ({}), answer: async () => ({}), dismiss: async () => ({}), archive: async () => ({}), deleteTask: async () => ({}), btw: async () => ({}), events: { on: (_: string, listener: () => void) => (calls.dialogs.push("subscribed"), () => void 0) } }
  const context: any = {
    location: { directory: "/work/app" },
    theme: {
      text: { base: c("#eeeeee"), muted: c("#808080"), action: { primary: { selected: c("#fab283"), base: c("#eeeeee") } }, feedback: { info: tone("#56b6c2"), success: tone("#7fd88f"), warning: tone("#f5a742"), error: tone("#e06c75") } },
      background: { action: { primary: { selected: c("#00000000") } } },
      border: { base: c("#484848") },
    },
    renderer: {
      terminalWidth: width,
      terminalHeight: height,
      on: (event: string, listener: (...args: any[]) => void) => (listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)), undefined),
      off: (event: string, listener: (...args: any[]) => void) => void listeners.get(event)?.delete(listener),
      copyToClipboardOSC52: (text: string) => (calls.copied.push(text), true),
      currentFocusedRenderable: undefined,
    },
    client: { rpc: () => rpc },
    data: { session: { get: () => ({ location: { directory: "/work/app" } }) }, location: { default: () => ({ directory: "/work/app" }) } },
    ui: {
      toast: { show: (o: { message: string }) => void calls.toasts.push(o.message) },
      dialog: { select: async () => undefined, set() {}, show: () => void calls.dialogs.push("show"), clear() {} },
      tabs: { enabled: () => false, focus: () => false },
      router: { navigate: (d: unknown) => void calls.navigated.push(d), current: () => ({ type: "session", sessionID: "ses_here" }) },
      panel: { close() {} },
    },
    keymap: {
      layer(factory: () => { mode?: string; priority?: number; commands?: { id: string }[] }) {
        // OpenCode's own check: the factory runs once at once, and a failure there is thrown out of layer().
        const first = factory()
        calls.layers.push({ mode: first.mode, priority: first.priority, ids: (first.commands ?? []).map((command) => command.id) })
      },
    },
  }
  return { context, calls, rpc, resize: (w: number, h: number) => listeners.get("resize")?.forEach((listener) => listener(w, h)) }
}

test("the shared board runs under the TUI host, whose keymap checks the command list at once", async () => {
  const { context, calls } = fakeContext()
  let host: ReturnType<typeof createTuiHost> | undefined
  const { renderOnce, captureCharFrame } = await testRender(
    () => {
      host = createTuiHost(context, () => "ses_here")
      return <Board host={host} />
    },
    { width: 100, height: 30 },
  )
  await new Promise((resolve) => setTimeout(resolve, 80))
  await renderOnce()
  const frame = captureCharFrame()
  expect(frame).toContain("PRs")
  expect(frame).toContain("Roadmap")

  const all = calls.layers.flatMap((layer) => layer.ids)
  expect(all).toContain("the-board.tab.roadmap")
  expect(all).toContain("the-board.close")
  // The dialog's own keys go in a global layer above the rest, as the TUI always had them.
  const dialogLayer = calls.layers.find((layer) => layer.ids.some((id) => id.startsWith("the-board.dialog")))
  expect(dialogLayer).toMatchObject({ mode: "global", priority: 100 })
  expect(dialogLayer!.ids.sort()).toEqual(["the-board.dialog.down", "the-board.dialog.enter", "the-board.dialog.up"])
  expect(calls.layers.find((layer) => layer.ids.includes("the-board.close"))!.ids.some((id) => id.startsWith("the-board.dialog"))).toBe(false)
  host!.dispose()
})

test("the host maps OpenCode's calls: toast, sessions, clipboard, size and directory", async () => {
  const { context, calls, resize } = fakeContext(120, 40)
  const host = createTuiHost(context, () => "ses_here")
  host.toast("Hello", "warning")
  expect(calls.toasts).toEqual(["Hello"])
  expect(host.navigation.copy("A task")).toBe(true)
  expect(calls.copied).toEqual(["A task"])
  expect(host.navigation.isShowingSession("ses_here")).toBe(true)
  expect(host.navigation.isShowingSession("ses_other")).toBe(false)
  expect(host.navigation.openSession("ses_other")).toBe(true)
  expect(calls.navigated).toEqual([{ type: "session", sessionID: "ses_other" }])
  expect(host.directory()).toBe("/work/app")
  expect([host.columns(), host.rows()]).toEqual([120, 40])
  expect(host.touch()).toBe(false)
  resize(34, 50)
  expect([host.columns(), host.rows()]).toEqual([34, 50])
  host.dispose()
  resize(80, 24)
  expect([host.columns(), host.rows()]).toEqual([34, 50])
})

test("the theme comes from OpenCode's theme", () => {
  const { context } = fakeContext()
  const host = createTuiHost(context, () => "ses_here")
  expect(host.theme.selected.text.toInts()).toEqual(c("#fab283").toInts())
  expect(host.theme.error.toInts()).toEqual(c("#e06c75").toInts())
  expect(host.theme.border.toInts()).toEqual(c("#484848").toInts())
  host.dispose()
})

test("a footer action of a select dialog becomes one of OpenCode's footer actions, and answers for the dialog", async () => {
  const { context } = fakeContext()
  let seen: any
  let cleared = 0
  // OpenCode's dialog stays open when a footer action runs and does not resolve by itself.
  context.ui.dialog.select = (options: unknown) => ((seen = options), new Promise(() => {}))
  context.ui.dialog.clear = () => void cleared++
  let host: ReturnType<typeof createTuiHost> | undefined
  await testRender(() => ((host = createTuiHost(context, () => "ses_here")), <box />), { width: 60, height: 10 })
  const answer = host!.dialogs.select<string>({
    title: "Switch project",
    options: [{ title: "app", value: "/work/app", current: true, aside: "alma" }],
    footer: [{ title: "Accounts", bind: "ctrl+a", value: "accounts" }],
    placeholder: "Search",
  })
  expect(seen.current).toBe("/work/app")
  expect(seen.options[0].footer).toBe("alma")
  expect(seen.actions).toHaveLength(1)
  expect(seen.actions[0]).toMatchObject({ bind: "ctrl+a", title: "Accounts", selection: "none" })
  // a search box, and what is shown at the right of a row goes to OpenCode's own row footer
  expect(seen.placeholder).toBe("Search")
  seen.actions[0].onTrigger()
  expect(await answer).toBe("accounts")
  expect(cleared).toBe(1)
  // without a footer there are no actions
  const plain = host!.dialogs.select<string>({ title: "T", options: [{ title: "x", value: "x" }] })
  expect(seen.actions).toBeUndefined()
  void plain
  host!.dispose()
})
