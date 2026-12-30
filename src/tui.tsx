/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createEffect, onCleanup, Show } from "solid-js"
import { Board } from "./view/Board.js"
import { createTuiHost, panelState } from "./tui-host.js"
import { createAccounts } from "./view/accounts.js"

/** The board as a panel of a session. The layout is the shared view (src/view/Board.tsx); this only hosts it in OpenCode's TUI. */
function Panel(props: { sessionID: string }) {
  const context = usePlugin()
  const host = createTuiHost(context, () => props.sessionID)
  onCleanup(() => host.dispose())
  return <Board host={host} />
}

export default Plugin.define({
  id: "the-board.tui",
  setup(context) {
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
      disposePanel?.()
      disposeFollow?.()
    }
    // The accounts screen needs no panel: it is OpenCode's own dialogs, so it opens from the home screen and from any session.
    // (Inside the panel the board also binds the "a" key to it.)
    const openAccounts = () => {
      const route = context.ui.router.current() as { type?: string; sessionID?: string }
      const host = createTuiHost(context, () => (route.type === "session" && route.sessionID ? route.sessionID : ""))
      void createAccounts({ host, resetKeys: () => {} })
        .open()
        .finally(() => host.dispose())
    }
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "the-board.accounts",
          title: "Git accounts",
          group: "Board",
          slash: { name: "accounts" },
          palette: true,
          run: openAccounts,
        },
        {
          id: "the-board.open",
          title: "Open the board",
          group: "Board",
          slash: { name: "board" },
          palette: true,
          run: () => {
            const opened = context.ui.panel.open("the-board")
            panelState.keepOpen = opened
            // The board is a panel of a session, and OpenCode opens a panel in the current session only: on the home screen there is none,
            // and the command used to do nothing at all, with no message.
            if (!opened) context.ui.toast.show({ message: "The board opens inside a session. Open or start a session, then run /board again.", variant: "warning" })
          },
        },
      ],
    }))
    return () => dispose()
  },
})
