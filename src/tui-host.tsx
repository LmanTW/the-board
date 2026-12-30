/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { getTreeSitterClient, RGBA, SyntaxStyle } from "@opentui/core"
import { spawn } from "node:child_process"
import { onCleanup, onMount } from "solid-js"
import type { Snapshot } from "./board.js"
import { TheBoard } from "./rpc.js"
import type { BoardApi, BoardCommand, BoardHost, BoardTheme, ProjectChoice, SelectFooter, SelectOption, ToastVariant } from "./view/host.js"
import { chooseProject, projectDirectory } from "./view/project-state.js"
import { trackSize } from "./view/size.js"

/** What the TUI plugin runtime hands to a plugin (the argument of `setup` and the result of `usePlugin()`). */
type Context = Plugin.Context

/** The board's colors from OpenCode's own theme, so the panel looks like the rest of the TUI. */
export function boardTheme(context: Context): BoardTheme {
  const theme = context.theme
  return {
    text: { base: theme.text.base, muted: theme.text.muted },
    selected: { text: theme.text.action.primary.selected, background: theme.background.action.primary.selected },
    action: theme.text.action.primary.base,
    info: theme.text.feedback.info.base,
    success: theme.text.feedback.success.base,
    warning: theme.text.feedback.warning.base,
    error: theme.text.feedback.error.base,
    border: theme.border.base,
  }
}

/** The folder the board was opened from: the session's, or where OpenCode was started when there is no session (the home screen). */
const openedFrom = (context: Context, sessionID: () => string) => {
  const session = sessionID() ? (context.data.session.get(sessionID()) as { location?: { directory?: string } } | undefined) : undefined
  return session?.location?.directory ?? (context.location ?? context.data.location.default())?.directory
}

/** The board's RPC, aimed at the project the board shows: the one chosen on its project bar, else the folder it was opened from. */
export function boardApi(context: Context, sessionID: () => string): BoardApi {
  const raw = context.client.rpc(TheBoard)
  const where = () => {
    const directory = projectDirectory(openedFrom(context, sessionID))
    return { location: directory ? { directory } : (context.location ?? context.data.location.default()) }
  }
  return {
    list: () => raw.list({}, where()) as Promise<Snapshot>,
    accounts: () => raw.accounts({}, where()) as ReturnType<BoardApi["accounts"]>,
    projectAccounts: (input) => raw.projectAccounts(input, where()) as ReturnType<BoardApi["projectAccounts"]>,
    addAccount: (input) => raw.addAccount(input, where()) as ReturnType<BoardApi["addAccount"]>,
    removeAccount: (input) => raw.removeAccount(input, where()),
    setDefaultAccount: (input) => raw.setDefaultAccount(input, where()),
    pinAccount: (input) => raw.pinAccount(input, where()),
    importable: (input) => raw.importable(input, where()) as ReturnType<BoardApi["importable"]>,
    importAccount: (input) => raw.importAccount(input, where()) as ReturnType<BoardApi["importAccount"]>,
    remove: (input) => raw.remove(input, where()),
    answer: (input) => raw.answer(input, where()),
    dismiss: (input) => raw.dismiss(input, where()),
    archive: (input) => raw.archive(input, where()),
    deleteTask: (input) => raw.deleteTask(input, where()),
    btw: (input) => raw.btw(input, where()),
    onUpdated: (listener) => raw.events.on("updated", listener),
  }
}

/** Whether the panel is meant to stay open as the human moves between sessions (see the `follow` slot in tui.tsx). */
export const panelState = { keepOpen: false }

const openInBrowser = (context: Context, url: string) => {
  const fallback = (remote = false) => {
    const copied = context.renderer.copyToClipboardOSC52(url)
    const reason = remote ? "You are on an SSH connection" : "Could not open a browser"
    context.ui.toast.show({ message: copied ? `${reason}. Copied the PR link instead: ${url}` : `${reason}: ${url}`, variant: "warning" })
  }
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) return fallback(true)
  const [cmd, args]: [string, string[]] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]]
  try {
    // Not `cmd /c start`: cmd reads an "&" in the address (GitLab's token page has one) as the end of the command.
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true })
    child.on("error", () => fallback())
    child.on("exit", (code) => {
      if (code !== 0) fallback()
    })
    child.unref()
  } catch {
    fallback()
  }
}

/** Gives the keyboard back to the transcript after the board opened a session, as the panel took it. */
const releaseFocus = (context: Context) => {
  const release = () => context.renderer.currentFocusedRenderable?.blur()
  release()
  setTimeout(release, 50)
  setTimeout(release, 250)
}

const Markdown = (context: Context) => (props: { content: string; streaming?: boolean }) => {
  const t = context.theme as any
  const style = SyntaxStyle.fromStyles(
    {
      default: { fg: t.markdown.text },
      conceal: { fg: t.text.muted },
      "markup.heading": { fg: t.markdown.heading, bold: true },
      "markup.strong": { fg: t.markdown.strong, bold: true },
      "markup.italic": { fg: t.markdown.emphasis, italic: true },
      "markup.strikethrough": { fg: t.text.muted },
      "markup.raw": { fg: t.markdown.code },
      "markup.raw.block": { fg: t.markdown.codeBlock },
      "markup.link": { fg: t.markdown.link },
      "markup.link.label": { fg: t.markdown.linkText, underline: true },
      "markup.link.url": { fg: t.markdown.link },
      "markup.list": { fg: t.markdown.listItem },
      "markup.quote": { fg: t.markdown.blockQuote, italic: true },
      comment: { fg: t.syntax.comment, italic: true },
      keyword: { fg: t.syntax.keyword },
      function: { fg: t.syntax.function },
      variable: { fg: t.syntax.variable },
      string: { fg: t.syntax.string },
      number: { fg: t.syntax.number },
      type: { fg: t.syntax.type },
      operator: { fg: t.syntax.operator },
      punctuation: { fg: t.syntax.punctuation },
    },
    context.renderer.nativeScene,
  )
  onCleanup(() => void context.renderer.idle().then(() => style.destroy()))
  return <markdown content={props.content} syntaxStyle={style} conceal streaming={props.streaming} treeSitterClient={getTreeSitterClient()} />
}

/**
 * The board's host inside the OpenCode TUI: OpenCode draws the dialogs and toasts, owns the keyboard and the clipboard, and
 * knows the sessions. The layout is the same Board component the web page shows.
 */
export function createTuiHost(context: Context, sessionID: () => string): BoardHost & { dispose(): void } {
  const sized = trackSize(context.renderer)
  const api = boardApi(context, sessionID)
  const toast = (message: string, variant?: ToastVariant) => context.ui.toast.show({ message, variant })

  return {
    api,
    theme: boardTheme(context),
    toast,
    dialogs: {
      select: <T extends string>(input: { title: string; options: SelectOption<T>[]; size?: "medium" | "large"; footer?: SelectFooter<T>[]; placeholder?: string }) => {
        // OpenCode's dialog keeps itself open when a footer action runs and does not resolve, so the action closes it and answers for it.
        let answer: (value: T | undefined) => void = () => {}
        const picked = new Promise<T | undefined>((resolve) => (answer = resolve))
        const shown = context.ui.dialog.select<T>({
          title: input.title,
          placeholder: input.placeholder,
          // OpenCode marks the option in effect itself, from `current`; a path or an id is a description to it, and its `footer` is the text at the right of the row.
          options: input.options.map((option) => ({ title: option.title, value: option.value, description: option.description, footer: option.aside, category: option.category, disabled: option.disabled })),
          current: input.options.find((option) => option.current)?.value,
          actions: input.footer?.map((action) => ({
            bind: action.bind,
            title: action.title,
            selection: "none" as const,
            onTrigger: () => {
              context.ui.dialog.clear()
              answer(action.value)
            },
          })),
        })
        void shown.then(answer, () => answer(undefined))
        return picked
      },
      show(render, onClose, options) {
        context.ui.dialog.set({ size: options?.size ?? "large", centered: options?.centered })
        context.ui.dialog.show(render, onClose)
      },
      clear: () => context.ui.dialog.clear(),
    },
    navigation: {
      openSession(target) {
        if (context.ui.tabs.enabled() && context.ui.tabs.focus(target)) return true
        context.ui.router.navigate({ type: "session", sessionID: target })
        return true
      },
      openUrl: (url) => openInBrowser(context, url),
      copy: (text) => context.renderer.copyToClipboardOSC52(text),
      releaseFocus: () => releaseFocus(context),
      close() {
        panelState.keepOpen = false
        context.ui.panel.close()
        // On the home page there is no panel: closing the board leaves the page.
        const here = context.ui.router.current() as { type?: string; name?: string } | undefined
        if (here?.type === "plugin" && here.name === "the-board") context.ui.router.navigate({ type: "home" })
      },
      isShowingSession(target) {
        const here = context.ui.router.current() as { type?: string; sessionID?: string } | undefined
        return here?.type === "session" && here.sessionID === target
      },
    },
    commands(factory) {
      // OpenCode runs a layer's factory at once to check it, and the view's command list reads things it defines further down
      // (it would fail with "Cannot access ... before initialization"). onMount runs once the view is built, still owned by it,
      // so the layers go away with the panel.
      onMount(() => {
        // A dialog the board shows itself takes the arrow keys and enter from the list behind it, at a higher priority.
        context.keymap.layer(() => ({ commands: factory().filter((command) => !command.dialog).map(toKeymapCommand) }))
        context.keymap.layer(() => ({ mode: "global", priority: 100, commands: factory().filter((command) => command.dialog).map(toKeymapCommand) }))
      })
    },
    directory: () => projectDirectory(openedFrom(context, sessionID)),
    // The projects OpenCode knows, newest first, and switching to one whatever session is shown.
    projects: {
      async list() {
        await context.data.project.sync().catch(() => undefined)
        const seen = new Map<string, ProjectChoice>()
        for (const project of context.data.project.list().toSorted((a, b) => (b.time?.active ?? 0) - (a.time?.active ?? 0))) {
          if (!project.canonical || seen.has(project.canonical)) continue
          seen.set(project.canonical, { id: project.id, directory: project.canonical, name: project.canonical.split("/").filter(Boolean).at(-1) ?? "/" })
        }
        return [...seen.values()]
      },
      select: (directory) => chooseProject(directory),
    },
    rows: () => sized.size().height,
    // The whole terminal, as the board always laid itself out in the TUI. The side panel is narrower, and could use the narrow layout.
    columns: () => sized.size().width,
    touch: () => false,
    Markdown: Markdown(context),
    dispose: () => sized.dispose(),
  }
}

const toKeymapCommand = (command: BoardCommand) => ({
  id: command.id,
  title: command.title,
  // OpenCode groups its palette entries ("Session", "Dialog") instead of prefixing titles; the board's are all "Board".
  group: "Board",
  bind: command.bind,
  palette: command.palette ? (true as const) : undefined,
  // Not in OpenCode's type, but the board has always passed it and OpenCode keeps such commands out of its listings.
  hidden: command.hidden,
  enabled: command.enabled,
  run: () => command.run(),
})

export type { RGBA }
