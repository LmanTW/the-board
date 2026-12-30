/** @jsxImportSource @opentui/solid */
import { RGBA, TextAttributes, type CliRenderer } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { trackSize } from "../view/size.js"
import { palettes, type Palette } from "./theme.js"
import type { BoardApi, BoardCommand, BoardHost, BoardTheme, DialogOptions, SelectFooter, SelectOption, ToastVariant } from "../view/host.js"
import { Board } from "../view/Board.js"
import { bindMatches, type KeyLike } from "../view/keys.js"
import { projectAccountLabel } from "../view/project-accounts.js"
import { matchesQuery } from "../view/search.js"
import { useTerminalDimensions, type JSX } from "@opentui/solid"

const transparent = RGBA.fromInts(0, 0, 0, 0)

/** The dark palette, as it always was. The page follows the browser's color scheme (see theme.ts); this is for a host that wants one fixed. */
export const defaultTheme: Palette = palettes.dark

/** The dialog widths of OpenCode's dialogWidth(). */
/** What the project dialog resolves with when its Accounts action is picked. Not a path, so it cannot be a project. */
const ACCOUNTS = "\0accounts"

const dialogWidth = (size: "medium" | "large") => (size === "large" ? 88 : 60)

/** A label that ends in the part worth reading, as a path does: it loses its start when it does not fit. */
export const fitStart = (text: string, max: number) => (text.length > max ? `…${text.slice(text.length - (max - 1))}` : text)

/** A left and right bar of ┃ and nothing else: OpenCode's SplitBorder, used by its toasts. */
const splitBorder = {
  topLeft: "",
  bottomLeft: "",
  vertical: "┃",
  topRight: "",
  bottomRight: "",
  horizontal: " ",
  bottomT: "",
  topT: "",
  cross: "",
  leftT: "",
  rightT: "",
}

export interface ProjectChoice {
  /** OpenCode's id for the project, the key its pinned accounts are kept under. */
  id?: string
  directory: string
  name: string
}

export interface WebHostOptions {
  api: BoardApi
  renderer: CliRenderer
  /** The projects the user can switch between, newest first. Omit it and the page shows one fixed project. */
  projects?: () => Promise<ProjectChoice[]>
  /** The directory shown at first. */
  directory?: string
  /** Called after the user picks another project, so the page can remember it. */
  onDirectory?: (directory: string) => void
  /** Signs the user out. When given, the project bar shows a "sign out" link and the "o" key runs it. */
  onSignOut?: () => void
  /** The main pointer is a finger: nothing hovers, so a dialog shows no focused option until a key moves it. */
  touch?: boolean
  /** The page was not loaded over https from this machine, so a token typed into it crosses the network in the clear. */
  insecure?: boolean
  /** Offer the accounts screen in the project dialog (and on ctrl+a). The screen itself is the board view's "the-board.account" command. */
  accounts?: boolean
  /** Whether the page is on screen. Reactive. A hidden board does not poll or reload (see trackVisibility). */
  visible?: () => boolean
  /** The colors, read each time they are drawn. Leave it out for the dark palette. Pass `followScheme().theme` to follow the browser. */
  theme?: Palette
  openUrl?: (url: string) => void
  /**
   * The address that shows an agent session, which "Go to the session" opens in a new tab with `openUrl`. Omit it on a
   * page with no OpenCode web app beside it: the board then says it cannot open sessions.
   */
  sessionUrl?: (sessionID: string) => string
  copy?: (text: string) => boolean
}

type OpenDialog = { render: () => JSX.Element; onClose: () => void; options: DialogOptions }
type Toast = { message: string; variant: ToastVariant }

const toastColor = (theme: BoardTheme, variant: ToastVariant) =>
  variant === "success" ? theme.success : variant === "warning" ? theme.warning : variant === "error" ? theme.error : theme.info

/**
 * A BoardHost for a page that owns the whole terminal: dialogs are drawn over the board, keys come from the
 * renderer's key input, and there are no agent sessions to open.
 */
export function createWebHost(options: WebHostOptions) {
  const theme = options.theme ?? defaultTheme
  const sized = trackSize(options.renderer)
  const [directory, setDirectory] = createSignal<string | undefined>(options.directory)
  const [dialog, setDialog] = createSignal<OpenDialog | undefined>()
  const [toast, setToast] = createSignal<Toast | undefined>()
  const layers: (() => BoardCommand[])[] = []
  // The select dialog handles its own keys: up, down, enter.
  let selectKeys: { move(delta: number): void; accept(): void; press(key: KeyLike): boolean; searchable: boolean } | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined

  const dismissToast = () => {
    if (toastTimer) clearTimeout(toastTimer)
    setToast(undefined)
  }

  const closeDialog = () => {
    const current = dialog()
    setDialog(undefined)
    selectKeys = undefined
    return current
  }

  /** Runs a command of the board view by its id, as its key would. */
  const runCommand = (id: string) => {
    const found = layers.flatMap((layer) => layer()).find((command) => command.id === id && !command.dialog && (command.enabled?.() ?? true))
    found?.run()
  }

  const handleKey = (key: KeyLike & { preventDefault?: () => void }) => {
    // The footer actions of a select dialog come first: their bindings are written with a modifier ("ctrl+a"), which the rest ignores.
    if (dialog() && selectKeys?.press(key)) {
      key.preventDefault?.()
      return
    }
    const commands = layers.flatMap((layer) => layer())
    if (dialog()) {
      if (selectKeys) {
        // A select dialog without a search box has no text field, so no key is meant for what is behind it. Left alone, OpenTUI also
        // gives the key to the focused scrollbox of the board, which scrolls (up, down, page up, j, k ...). With a search box the
        // letters are the search's: only the keys that move through the list and choose are taken.
        const own = key.name === "up" || key.name === "down" || key.name === "return"
        if (!selectKeys.searchable || own) key.preventDefault?.()
        if (key.name === "up") return selectKeys.move(-1)
        if (key.name === "down") return selectKeys.move(1)
        if (key.name === "return") return selectKeys.accept()
      }
      const match = commands.find((command) => command.dialog && command.bind && bindMatches(command.bind, key) && (command.enabled?.() ?? true))
      if (match) {
        key.preventDefault?.()
        return match.run()
      }
      if (key.name === "escape") {
        key.preventDefault?.()
        const current = closeDialog()
        current?.onClose()
      }
      return
    }
    const match = commands.find((command) => !command.dialog && command.bind && bindMatches(command.bind, key) && (command.enabled?.() ?? true))
    if (match) {
      key.preventDefault?.()
      match.run()
    }
  }
  options.renderer.keyInput.on("keypress", handleKey)

  const host: BoardHost = {
    api: options.api,
    theme,
    dialogs: {
      select<T extends string>(input: { title: string; options: SelectOption<T>[]; size?: "medium" | "large"; footer?: SelectFooter<T>[]; placeholder?: string }) {
        return new Promise<T | undefined>((resolve) => {
          const [cursor, setCursor] = createSignal(Math.max(0, input.options.findIndex((option) => !option.disabled)))
          const [keyed, setKeyed] = createSignal(false)
          // What is typed in the search box, and the rows it leaves. A row matches when every word typed is in its title, its path or its aside.
          const [query, setQuery] = createSignal("")
          const shown = createMemo(() => input.options.filter((option) => matchesQuery(query(), [option.title, option.description, option.aside])))
          createEffect(on(query, () => setCursor(Math.max(0, shown().findIndex((option) => !option.disabled))), { defer: true }))
          const finish = (value: T | undefined) => {
            closeDialog()
            resolve(value)
          }
          selectKeys = {
            move(delta) {
              setKeyed(true)
              const rows = shown()
              const count = rows.length
              for (let step = 1; step <= count; step++) {
                const next = (cursor() + delta * step + count * step) % count
                if (!rows[next]!.disabled) return setCursor(next)
              }
            },
            accept() {
              const picked = shown()[cursor()]
              if (picked && !picked.disabled) finish(picked.value)
            },
            press(key) {
              const action = input.footer?.find((item) => bindMatches(item.bind, key))
              if (!action) return false
              finish(action.value)
              return true
            },
            searchable: input.placeholder !== undefined,
          }
          setDialog({
            options: { size: input.size ?? "medium" },
            onClose: () => finish(undefined),
            // The layout of OpenCode's DialogSelect: a bold title with a muted "esc" at the right, a blank row, then
            // the list. Rows are inset by one cell, the focused row is dark text on the accent color, the option that
            // is in effect carries a ●, and the pointer moves the focus only when it moves (not when rows scroll).
            render: () => {
              const dimensions = useTerminalDimensions()
              // Rows the list wants: on a phone an option with a path or a description takes a second row, which the list must leave room for.
              const wanted = () => shown().reduce((rows, option) => rows + 1 + (narrow() && option.description ? (option.descriptionIsLabel ? 1 : 2) : 0) + (narrow() && option.aside ? 1 : 0), 0)
              const height = () => Math.min(wanted(), Math.max(3, Math.floor(dimensions().height / 2) - 6))
              // A phone has about 35 columns: the dialog's side padding and the option indent leave room for four words.
              const narrow = () => dimensions().width < 70
              // What a title may take: the dialog's width less its padding, the "esc" and the gap before it. Longer ends in an ellipsis.
              const pad = () => (narrow() ? 1 : 3)
              const room = () => Math.max(8, Math.min(dialogWidth(input.size === "large" ? "large" : "medium"), dimensions().width - 2) - 2 * pad() - 7)
              const fit = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
              // What an option's own line may take: the dialog's width less the padding of the dialog, the list and the row.
              const lineRoom = (current: boolean) => Math.max(8, Math.min(dialogWidth(input.size === "large" ? "large" : "medium"), dimensions().width - 2) - 2 * pad() - 4 - (current ? 2 : 0))
              let list: { scrollChildIntoView?(id: string): void } | undefined
              createEffect(() => {
                const position = cursor()
                queueMicrotask(() => list?.scrollChildIntoView?.(`select-option-${position}`))
              })
              return (
                <box flexDirection="column">
                <box flexDirection="column" paddingLeft={pad()} paddingRight={pad()} paddingBottom={1}>
                  <box flexDirection="row" justifyContent="space-between" gap={2} paddingLeft={1} paddingRight={1}>
                    <text attributes={TextAttributes.BOLD} fg={theme.text.base} flexShrink={1} wrapMode="none">
                      {fit(input.title, room())}
                    </text>
                    <text fg={theme.text.muted} flexShrink={0} onMouseUp={() => finish(undefined)}>
                      esc
                    </text>
                  </box>
                  <box height={1} flexShrink={0} />
                  <Show when={input.placeholder !== undefined}>
                    <box paddingLeft={1} paddingRight={1} paddingBottom={1} flexShrink={0}>
                      <input
                        focused
                        placeholder={input.placeholder}
                        textColor={theme.text.base}
                        focusedTextColor={theme.text.base}
                        placeholderColor={theme.text.muted}
                        onInput={(value: string) => setQuery(value)}
                      />
                    </box>
                  </Show>
                  <scrollbox
                    ref={(el: any) => (list = el)}
                    paddingLeft={1}
                    paddingRight={1}
                    scrollbarOptions={{ visible: false }}
                    height={height()}
                    flexShrink={0}
                  >
                    <Show when={shown().length === 0}>
                      <text fg={theme.text.muted}>No results found</text>
                    </Show>
                    <For each={shown()}>
                      {(option, index) => {
                        const active = () => cursor() === index() && (!options.touch || keyed())
                        const fg = () =>
                          option.disabled ? theme.text.muted : active() ? theme.focused.text : option.current ? theme.selected.text : theme.text.base
                        return (
                          <box
                            id={`select-option-${index()}`}
                            onMouseMove={() => !option.disabled && cursor() !== index() && setCursor(index())}
                            onMouseDown={() => !option.disabled && setCursor(index())}
                            onMouseUp={() => !option.disabled && finish(option.value)}
                          >
                            <box
                              flexDirection="row"
                              gap={1}
                              paddingLeft={option.current ? 1 : narrow() ? 1 : 3}
                              paddingRight={narrow() ? 1 : 3}
                              backgroundColor={active() ? theme.focused.background : transparent}
                            >
                              <Show when={option.current}>
                                <text flexShrink={0} fg={fg()}>
                                  ●
                                </text>
                              </Show>
                              <box flexGrow={1} flexDirection="column">
                                <box flexDirection="row" gap={2}>
                                  <text fg={fg()} overflow="hidden" wrapMode="none" flexGrow={1} flexShrink={1}>
                                    {option.title}
                                    <Show when={option.description && !narrow()}>
                                      <span style={{ fg: active() ? theme.focused.text : theme.text.muted }}>
                                        {" " + (option.descriptionIsLabel ? fitStart(option.description!, Math.max(8, lineRoom(!!option.current) - 4 - option.title.length - 1 - (option.aside ? option.aside.length + 2 : 0))) : option.description)}
                                      </span>
                                    </Show>
                                  </text>
                                  <Show when={option.aside && !narrow()}>
                                    <text fg={active() ? theme.focused.text : theme.text.muted} flexShrink={0} wrapMode="none">
                                      {option.aside}
                                    </text>
                                  </Show>
                                </box>
                                <Show when={option.description && narrow()}>
                                  <text
                                    wrapMode={option.descriptionIsLabel ? "none" : "word"}
                                    overflow="hidden"
                                    fg={active() ? theme.focused.text : theme.text.muted}
                                  >
                                    {option.descriptionIsLabel ? fitStart(option.description!, lineRoom(!!option.current)) : option.description}
                                  </text>
                                </Show>
                                <Show when={option.aside && narrow()}>
                                  <text wrapMode="none" overflow="hidden" fg={active() ? theme.focused.text : theme.text.muted}>
                                    {fit(option.aside!, lineRoom(!!option.current))}
                                  </text>
                                </Show>
                              </box>
                            </box>
                          </box>
                        )
                      }}
                    </For>
                  </scrollbox>
                </box>
                {/* OpenCode's footer of a select dialog: a full-width strip a shade lighter than the panel, with a row of padding above, the
                    action's name indented and its key muted after it. */}
                <Show when={input.footer?.length}>
                  <box flexDirection="column" backgroundColor={theme.raised.high} paddingTop={1} paddingBottom={1} paddingLeft={narrow() ? 2 : 4} paddingRight={narrow() ? 2 : 4} flexShrink={0}>
                    <box flexDirection="row" gap={3}>
                      <For each={input.footer}>
                        {(action) => (
                          <box flexDirection="row" gap={1} flexShrink={0} onMouseUp={() => finish(action.value)}>
                            <text fg={theme.text.base} wrapMode="none">{action.title}</text>
                            <text fg={theme.text.muted} wrapMode="none">{action.bind}</text>
                          </box>
                        )}
                      </For>
                    </box>
                  </box>
                </Show>
                </box>
              )
            },
          })
        })
      },
      show(render, onClose, dialogOptions = {}) {
        selectKeys = undefined
        setDialog({ render, onClose, options: dialogOptions })
      },
      clear() {
        closeDialog()
      },
    },
    navigation: {
      openSession: (sessionID) => {
        if (!options.sessionUrl || !options.openUrl) return false
        options.openUrl(options.sessionUrl(sessionID))
        return true
      },
      openUrl: (url) => options.openUrl?.(url),
      copy: (text) => options.copy?.(text) ?? false,
      releaseFocus: () => {},
      close: () => {},
      isShowingSession: () => false,
    },
    toast(message, variant = "info") {
      if (toastTimer) clearTimeout(toastTimer)
      setToast({ message, variant })
      toastTimer = setTimeout(() => setToast(undefined), 5000)
    },
    commands(factory) {
      layers.push(factory)
      onCleanup(() => {
        const index = layers.indexOf(factory)
        if (index >= 0) layers.splice(index, 1)
      })
    },
    directory,
    rows: () => sized.size().height,
    columns: () => sized.size().width,
    touch: () => options.touch === true,
    visible: options.visible,
    insecure: () => options.insecure === true,
    Markdown: (props) => (
      <text wrapMode="word" fg={theme.text.base}>
        {props.content}
      </text>
    ),
  }

  const chooseProject = async () => {
    if (!options.projects) return host.toast("This page shows a single project.", "info")
    let choices: ProjectChoice[]
    try {
      choices = await options.projects()
    } catch (error) {
      return host.toast(`Could not list projects: ${error instanceof Error ? error.message : String(error)}`, "error")
    }
    if (choices.length === 0) return host.toast("The server lists no projects.", "warning")
    const current = directory()
    // The account each project signs in to its host with, at the right of its row. A server that cannot say leaves the rows as they were.
    const asides = new Map<string, string | undefined>()
    if (options.accounts) {
      try {
        const answer = await options.api.projectAccounts({ projects: choices.map((choice) => ({ id: choice.id ?? "", directory: choice.directory })) })
        for (const row of answer.rows) asides.set(row.directory, projectAccountLabel(row))
      } catch {}
    }
    const picked = await host.dialogs.select<string>({
      title: "Switch project",
      size: "large",
      placeholder: "Search",
      options: choices.map((choice) => ({
        title: choice.name,
        description: choice.directory,
        descriptionIsLabel: true,
        value: choice.directory,
        current: choice.directory === current,
        aside: asides.get(choice.directory),
      })),
      // The accounts are one key away on the footer, as "connect provider" is under OpenCode's model list.
      footer: options.accounts ? [{ title: "Accounts", bind: "ctrl+a", value: ACCOUNTS }] : undefined,
    })
    if (picked === ACCOUNTS) return runCommand("the-board.account")
    if (!picked || picked === current) return
    // The page points its API at the project first: setting the signal makes the board reload at once, and that request
    // has to ask for the new project, not the old one.
    options.onDirectory?.(picked)
    setDirectory(picked)
  }
  layers.push(() => [
    { id: "the-board.project", title: "Board: switch project", bind: "ctrl+p", palette: true, run: () => void chooseProject() },
    ...(options.onSignOut ? [{ id: "the-board.signout", title: "Board: sign out", bind: "ctrl+o", palette: true, run: () => options.onSignOut!() }] : []),
  ])

  const ProjectBar = () => {
    const dimensions = useTerminalDimensions()
    const narrow = () => dimensions().width < 70
    const signOut = () => (options.onSignOut ? (narrow() ? "  sign out" : "  ctrl+o sign out").length : 0)
    // The path takes what the label, the hints and the padding leave, and keeps its end when it is longer.
    const room = () => Math.max(8, dimensions().width - 2 - "Project: ".length - (narrow() ? 0 : "ctrl+p switch".length) - signOut() - 1)
    return (
    <box
      flexDirection="row"
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      border={["bottom"]}
      borderStyle="single"
      borderColor={theme.border}
      onMouseUp={() => void chooseProject()}
    >
      <text fg={theme.text.muted} flexShrink={0}>Project: </text>
      <text fg={theme.action} wrapMode="none" flexShrink={1}>{fitStart(directory() ?? "default", room())}</text>
      <box flexGrow={1} />
      <Show when={!narrow()}>
        <text fg={theme.text.muted}>ctrl+p switch</text>
      </Show>
      <Show when={options.onSignOut}>
        <box onMouseUp={(event: { stopPropagation(): void }) => {
          event.stopPropagation()
          options.onSignOut!()
        }}>
          <text fg={theme.text.muted} flexShrink={0}>{narrow() ? "  sign out" : "  ctrl+o sign out"}</text>
        </box>
      </Show>
    </box>
    )
  }

  const App = () => (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background}>
      <Show when={options.projects}>
        <ProjectBar />
      </Show>
      <box flexGrow={1} flexShrink={1}>
        <Board host={host} />
      </box>
      <Show when={dialog()}>
        {(open: Accessor<OpenDialog>) => {
          const dimensions = useTerminalDimensions()
          // OpenCode's Dialog: a dimmed backdrop that closes the dialog when clicked, and a borderless raised panel
          // of fixed width a quarter of the way down (or centered), whose own clicks do not reach the backdrop.
          return (
            <box
              position="absolute"
              top={0}
              left={0}
              width={dimensions().width}
              height={dimensions().height}
              zIndex={3000}
              alignItems="center"
              justifyContent={open().options.centered ? "center" : undefined}
              paddingTop={open().options.centered ? 0 : Math.floor(dimensions().height / 4)}
              backgroundColor={RGBA.fromInts(0, 0, 0, 150)}
              onMouseUp={() => {
                const current = closeDialog()
                current?.onClose()
              }}
            >
              <box
                onMouseUp={(event: { stopPropagation(): void }) => event.stopPropagation()}
                width={dialogWidth(open().options.size === "large" ? "large" : "medium")}
                maxWidth={dimensions().width - 2}
                maxHeight={dimensions().height - 2}
                backgroundColor={theme.raised.base}
                paddingTop={1}
              >
                {open().render()}
              </box>
            </box>
          )
        }}
      </Show>
      <Show when={toast()}>
        {(shown: Accessor<Toast>) => {
          const dimensions = useTerminalDimensions()
          // OpenCode's toast: top right, a ┃ bar in the variant color on both sides, raised background, "x" to dismiss.
          return (
            <box
              position="absolute"
              top={1}
              right={2}
              zIndex={4000}
              maxWidth={Math.min(60, dimensions().width - 6)}
              justifyContent="center"
              alignItems="flex-start"
              borderColor={toastColor(theme, shown().variant)}
              border={["left", "right"]}
              customBorderChars={splitBorder}
              onMouseUp={() => dismissToast()}
            >
              <box width="100%" paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} backgroundColor={theme.raised.high}>
                <box flexDirection="row" width="100%">
                  <text fg={theme.text.base} wrapMode="word" flexGrow={1}>
                    {shown().message}
                  </text>
                  <text flexShrink={0} marginLeft={2} wrapMode="none" fg={theme.text.muted}>
                    x
                  </text>
                </box>
              </box>
            </box>
          )
        }}
      </Show>
    </box>
  )

  return {
    App,
    host,
    chooseProject,
    dispose: () => {
      options.renderer.keyInput.off("keypress", handleKey)
      sized.dispose()
    },
  }
}
