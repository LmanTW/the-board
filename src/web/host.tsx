/** @jsxImportSource @opentui/solid */
import { RGBA, TextAttributes, type CliRenderer } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { trackSize } from "../view/size.js"
import { palettes, type Palette } from "./theme.js"
import type { BoardApi, BoardCommand, BoardHost, BoardTheme, DialogOptions, ProjectChoice, SelectFooter, SelectOption, ToastVariant } from "../view/host.js"
import { Board } from "../view/Board.js"
import { bindMatches, type KeyLike } from "../view/keys.js"
import { matchesQuery } from "../view/search.js"
import { useTerminalDimensions, type JSX } from "@opentui/solid"

const transparent = RGBA.fromInts(0, 0, 0, 0)

/** The dark palette, as it always was. The page follows the browser's color scheme (see theme.ts); this is for a host that wants one fixed. */
export const defaultTheme: Palette = palettes.dark

/** The dialog widths of OpenCode's dialogWidth(). */
const dialogWidth = (size: "medium" | "large") => (size === "large" ? 88 : 60)

/** A label that ends in the part worth reading, as a path does: it loses its start when it does not fit. */
export { fitStart } from "../view/fit.js"
import { fitStart } from "../view/fit.js"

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

export type { ProjectChoice } from "../view/host.js"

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
            // is in effect carries a small square in the margin, and the pointer moves the focus only when it moves (not when rows scroll).
            render: () => {
              const dimensions = useTerminalDimensions()
              // Rows the list wants: on a phone an option with a path or a description takes a second row, which the list must leave room for.
              // A category heading takes a row, and a blank one before it unless it is the first row.
              const headings = (option: SelectOption<T>, index: number) => (option.category && shown()[index - 1]?.category !== option.category ? (index === 0 ? 1 : 2) : 0)
              const wanted = () => shown().reduce((rows, option, index) => rows + headings(option, index) + 1 + (narrow() && option.description ? (option.descriptionIsLabel ? 1 : 2) : 0) + (narrow() && option.aside ? 1 : 0), 0)
              const height = () => Math.min(wanted(), Math.max(3, Math.floor(dimensions().height / 2) - 6))
              // A phone has about 35 columns: the dialog's side padding and the option indent leave room for four words.
              const narrow = () => dimensions().width < 70
              // What a title may take: the dialog's width less its padding, the "esc" and the gap before it. Longer ends in an ellipsis.
              const pad = () => (narrow() ? 1 : 3)
              const room = () => Math.max(8, Math.min(dialogWidth(input.size === "large" ? "large" : "medium"), dimensions().width - 2) - 2 * pad() - 7)
              const fit = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
              // What an option's own line may take: the dialog's width less the padding of the dialog, the list and the row.
              const lineRoom = (current: boolean) => Math.max(8, Math.min(dialogWidth(input.size === "large" ? "large" : "medium"), dimensions().width - 2) - 2 * pad() - 2 - (current ? 2 : 0))
              let list: { scrollChildIntoView?(id: string): void } | undefined
              createEffect(() => {
                const position = cursor()
                queueMicrotask(() => list?.scrollChildIntoView?.(`select-option-${position}`))
              })
              return (
                <box flexDirection="column">
                <box flexDirection="column" paddingBottom={1}>
                  <box flexDirection="row" justifyContent="space-between" gap={2} paddingLeft={pad() + 1} paddingRight={pad() + 1}>
                    <text attributes={TextAttributes.BOLD} fg={theme.text.base} flexShrink={1} wrapMode="none">
                      {fit(input.title, room())}
                    </text>
                    <text fg={theme.text.muted} flexShrink={0} onMouseUp={() => finish(undefined)}>
                      esc
                    </text>
                  </box>
                  <box height={1} flexShrink={0} />
                  <Show when={input.placeholder !== undefined}>
                    <box paddingLeft={pad() + 1} paddingRight={pad() + 1} paddingBottom={1} flexShrink={0}>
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
                    paddingRight={1}
                    scrollbarOptions={{ visible: false }}
                    height={height()}
                    flexShrink={0}
                  >
                    <Show when={shown().length === 0}>
                      <box paddingLeft={pad()}>
                        <text fg={theme.text.muted}>No results found</text>
                      </box>
                    </Show>
                    <For each={shown()}>
                      {(option, index) => {
                        const active = () => cursor() === index() && (!options.touch || keyed())
                        const fg = () =>
                          option.disabled ? theme.text.muted : active() ? theme.focused.text : theme.text.base
                        return (
                          <box flexDirection="column">
                          <Show when={headings(option, index()) > 0}>
                            <box paddingTop={index() === 0 ? 0 : 1} paddingLeft={pad() + 1}>
                              <text attributes={TextAttributes.BOLD} fg={theme.text.muted} wrapMode="none">{option.category}</text>
                            </box>
                          </Show>
                          <box
                            id={`select-option-${index()}`}
                            flexDirection="row"
                            onMouseMove={() => !option.disabled && cursor() !== index() && setCursor(index())}
                            onMouseDown={() => !option.disabled && setCursor(index())}
                            onMouseUp={() => !option.disabled && finish(option.value)}
                          >
                            {/* The focused row has a bar in the dialog's left margin, as OpenCode's list has. */}
                            <text flexShrink={0} fg={theme.selected.text} wrapMode="none">{active() ? "┃" : " "}</text>
                            <box
                              flexDirection="row"
                              flexGrow={1}
                              gap={narrow() ? 0 : 1}
                              paddingLeft={narrow() ? 0 : 1}
                              paddingRight={narrow() ? 1 : 3}
                              backgroundColor={active() ? theme.focused.background : transparent}
                            >
                              {/* bar (1) + padding + marker (1) + gap lands the title where the dialog's title and search box start: pad() + 1. */}
                              <box width={1} flexShrink={0}>
                                <text flexShrink={0} fg={active() ? theme.focused.text : theme.selected.text}>
                                  {option.current ? "▪" : " "}
                                </text>
                              </box>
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
                    <box flexDirection="row" gap={2}>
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
    signOut: options.onSignOut,
    projects: options.projects
      ? {
          list: async () => options.projects!(),
          // The page points its API at the project first: setting the signal makes the board reload at once, and that request
          // has to ask for the new project, not the old one.
          select(next) {
            options.onDirectory?.(next)
            setDirectory(next)
          },
        }
      : undefined,
    visible: options.visible,
    insecure: () => options.insecure === true,
    Markdown: (props) => (
      <text wrapMode="word" fg={theme.text.base}>
        {props.content}
      </text>
    ),
  }

  const App = () => (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background}>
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
    dispose: () => {
      options.renderer.keyInput.off("keypress", handleKey)
      sized.dispose()
    },
  }
}
