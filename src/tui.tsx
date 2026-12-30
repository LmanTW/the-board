/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createEffect, onCleanup, Show } from "solid-js"
import { Board } from "./view/Board.js"
import { createTuiHost, panelState } from "./tui-host.js"

/** The board as a panel of a session. The layout is the shared view (src/view/Board.tsx); this only hosts it in OpenCode's TUI. */
function Panel(props: { sessionID: string }) {
  const context = usePlugin()
  const host = createTuiHost(context, () => props.sessionID)
  onCleanup(() => host.dispose())
  return <Board host={host} />
}

/** The board as a full-screen page: what /board opens on the home screen, where there is no session to hold a panel. */
function HomePage() {
  const context = usePlugin()
  const host = createTuiHost(context, () => "")
  onCleanup(() => host.dispose())
  return <Board host={host} />
}

export default Plugin.define({
  id: "the-board.tui",
  setup(context) {
    const disposePage = context.ui.router.register({ name: "the-board", render: () => <HomePage /> })
    const disposePanel = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === "the-board"}>
          <Panel sessionID={panel.sessionID} />
        </Show>
      ),
    })
    // Once opened, the panel follows the human into the next session, until the board is closed.
    const disposeFollow = context.ui.slot({
      append: "app",
      render: () => {
        let lastSession: string | undefined
        createEffect(() => {
          const route = context.ui.router.current() as { type?: string; sessionID?: string }
          const session = route.type === "session" ? route.sessionID : undefined
          const previous = lastSession
          lastSession = session
          if (!panelState.keepOpen || !session || session === previous) return
          setTimeout(() => {
            if (panelState.keepOpen && !context.ui.panel.current()) context.ui.panel.open("the-board")
          }, 0)
        })
        return null
      },
    })
    const dispose = () => {
      disposePage?.()
      disposePanel?.()
      disposeFollow?.()
    }
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "the-board.open",
          title: "Open the board",
          group: "Board",
          slash: { name: "board" },
          palette: true,
          run: () => {
            // Inside a session the board is its side panel. On the home screen there is no session to hold a panel, so it is a page of its own.
            if (context.ui.panel.open("the-board")) {
              panelState.keepOpen = true
              return
            }
            panelState.keepOpen = false
            context.ui.router.navigate({ type: "plugin", name: "the-board" })
          },
        },
      ],
    }))
    return () => dispose()
  },
})
