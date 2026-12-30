import type { RGBA } from "@opentui/core"
import type { ProjectAccountRow } from "./project-accounts.js"
import type { PublicAccount as AccountRow } from "../forge/accounts.js"
import type { JSX } from "@opentui/solid"
import type { Snapshot } from "../board.js"

/**
 * Everything the board view needs from the program that shows it. The view itself imports only @opentui/core,
 * @opentui/solid and solid-js, so the same code runs inside the OpenCode TUI (host: ./tui-host) and in a browser
 * tab on OpenTUI's wasm build (host: the web entry). Nothing here may mention OpenCode, Node or the DOM.
 */

/** The calls the view makes to the board server. Mirrors the TheBoard RPC in ../rpc.ts. */
export interface BoardApi {
  /**
   * The board. `tab` says which tab is on screen: a source that can send less (the web board's) sends only what that tab reads
   * and what is common to all, and the rest of the snapshot is what it was. Leave it out, or ignore it, to get everything.
   */
  list(tab?: string): Promise<Snapshot>
  /** The last snapshot of a project (the current one when none is named), if one is kept: shown at once while `list` fetches the new one. */
  cached?(directory?: string): Snapshot | undefined
  remove(input: { url: string }): Promise<unknown>
  answer(input: { id: string; answer: string }): Promise<unknown>
  dismiss(input: { id: string }): Promise<unknown>
  archive(input: { id: string }): Promise<unknown>
  deleteTask(input: { id: string }): Promise<unknown>
  btw(input: { id: string; text: string }): Promise<unknown>
  /** The accounts the board signs in to git hosts with, as this project sees them. Never a token. */
  accounts(): Promise<{ accounts: AccountRow[] }>
  /** Adds an account: the host checks the token and says whose it is. A token that does not work is refused with the host's reason. */
  addAccount(input: { kind: "github" | "gitlab"; host: string; token: string }): Promise<{ id: string; login: string }>
  removeAccount(input: { id: string }): Promise<unknown>
  setDefaultAccount(input: { id: string }): Promise<unknown>
  /** This project uses the account on its host. An empty `id` and a `host` go back to the host's default. */
  pinAccount(input: { id: string; host?: string }): Promise<unknown>
  /** Whether an installed gh or glab is signed in to the host, so its login can be imported. */
  importable(input: { kind: "github" | "gitlab"; host: string }): Promise<{ available: boolean }>
  importAccount(input: { kind: "github" | "gitlab"; host: string }): Promise<{ id: string; login: string }>
  /** For each project, the account it signs in to its git host with, shown at the right of its row in the project switcher. Never a token. */
  projectAccounts(input: { projects: { id: string; directory: string }[] }): Promise<{ rows: ProjectAccountRow[] }>
  /** Calls `listener` when the server says the board changed. Returns the unsubscribe function. */
  onUpdated(listener: () => void): () => void
}

/** Semantic colors the view uses, as RGBA values. The TUI host maps its theme; the web host ships a default. */
export interface BoardTheme {
  text: { base: RGBA; muted: RGBA }
  /** A selected row of the board. In OpenCode's default theme the text turns orange and the background stays transparent. */
  selected: { text: RGBA; background: RGBA }
  /** The scrollbars. Leave it out to keep OpenTUI's own dark ones, which suit a dark page only. */
  scrollbar?: { track: RGBA; thumb: RGBA }
  action: RGBA
  info: RGBA
  success: RGBA
  warning: RGBA
  error: RGBA
  border: RGBA
}

/** What a host needs to draw its own dialogs and toasts. The TUI has none of it: OpenCode draws them. */
export interface DialogTheme {
  /** The page behind everything. */
  background: RGBA
  /** Dialog panel (`base`) and toast (`high`) backgrounds. */
  raised: { base: RGBA; high: RGBA }
  /** The focused row of a dialog list: dark text on the accent color. */
  focused: { text: RGBA; background: RGBA }
}

export type ToastVariant = "success" | "warning" | "error" | "info"

/**
 * An action on the footer row of a select dialog, with the key that runs it, like "connect provider  ctrl+a" under OpenCode's model
 * list. Picking it resolves the dialog with its `value`. A binding is written like "ctrl+a": a plain letter would go into the search box.
 */
export interface SelectFooter<T> {
  title: string
  bind: string
  value: T
}

export interface SelectOption<T> {
  title: string
  value: T
  disabled?: boolean
  /** Muted text after the title. */
  description?: string
  /**
   * The description is a label that must stay on one line, such as a path. On a narrow screen it goes under the title and
   * loses its start (…/projects/app) when it does not fit, where prose would wrap.
   */
  descriptionIsLabel?: boolean
  /** Marks the option that is in effect now with a small square in the margin, as OpenCode does. */
  current?: boolean
  /** Muted text at the right end of the row (the account a project signs in with, for example). Searchable. */
  aside?: string
  /** A heading the row is listed under, like "Connected accounts" in OpenCode's own account list. Rows of one category must be next to each other; rows without one come first. */
  category?: string
}

export interface DialogOptions {
  size?: "medium" | "large"
  centered?: boolean
}

export interface BoardDialogs {
  /** A list the user picks one entry from. Resolves undefined when dismissed. */
  select<T extends string>(input: {
    title: string
    options: SelectOption<T>[]
    size?: "medium" | "large"
    footer?: SelectFooter<T>[]
    /** When set the dialog has a search box with this placeholder, and the list narrows to the rows that match what is typed. */
    placeholder?: string
  }): Promise<T | undefined>
  /** Shows custom content. `onClose` runs when the host dismisses it (Escape, clicking outside). */
  show(render: () => JSX.Element, onClose: () => void, options?: DialogOptions): void
  clear(): void
}

/** One keyboard command. `bind` uses OpenTUI key names: "1", "tab", "up", "return", "escape", "q". */
export interface BoardCommand {
  id: string
  title?: string
  bind?: string
  /** Offer it in the host's command palette, when it has one. */
  palette?: boolean
  /** Keep it out of help and palette listings. */
  hidden?: boolean
  enabled?: () => boolean
  /** True for the keys of a dialog the view shows itself. While any dialog is open, a host runs only these. */
  dialog?: boolean
  run: () => void
}

/** What a host can do besides drawing. Everything here is optional behavior the view works without. */
export interface BoardNavigation {
  /** Opens the agent session a task or PR belongs to. Resolves false when the host has no sessions. */
  openSession(sessionID: string): boolean
  /** Opens a link in the user's browser. */
  openUrl(url: string): void
  /** Copies text to the user's clipboard. Resolves false when it could not. */
  copy(text: string): boolean
  /** Gives keyboard focus back to the main view after leaving the board. */
  releaseFocus(): void
  /** Called by the "close" command. The TUI hides its side panel; the web page ignores it. */
  close(): void
  /** True when the host is already showing the given session, so "go to the session" has nothing to do. */
  isShowingSession(sessionID: string): boolean
}

/** A project the board can show. */
export interface ProjectChoice {
  /** OpenCode's id for the project, the key its pinned accounts are kept under. */
  id?: string
  directory: string
  name: string
}

/**
 * Switching between projects. A host that has it gets a project bar on top of the board: the project's path, `ctrl+p` to switch, and
 * the git account the project signs in with. The board shows one project at a time, chosen here and not by the session being viewed.
 */
export interface BoardProjects {
  /** The projects to choose from, newest first. */
  list(): Promise<ProjectChoice[]>
  /** Shows another project: the host points the board's calls at it, and `directory()` changes. */
  select(directory: string): void
}

export interface BoardHost {
  api: BoardApi
  theme: BoardTheme
  dialogs: BoardDialogs
  navigation: BoardNavigation
  toast(message: string, variant?: ToastVariant): void
  /** Registers commands for as long as the calling component lives. */
  commands(factory: () => BoardCommand[]): void
  /** The directory the board shows, or undefined for the host's default. A change reloads the board. */
  directory(): string | undefined
  /** Signs the user out. When given, the project bar shows a "sign out" link. */
  signOut?: () => void
  /** Present when the board can switch project. Left out, the board shows one fixed project and has no project bar. */
  projects?: BoardProjects
  /** Terminal height in rows; the view sizes its dialogs from it. */
  rows(): number
  /** Width in columns of the area the board is drawn in, reactive. The view switches to its narrow layout below 70. */
  columns(): number
  /**
   * The main pointer is a finger. Nothing hovers then, so the view draws no selected row (the first one, or the one last
   * touched) until a key moves the selection.
   */
  touch(): boolean
  /** Whether the board is on screen. Reactive. While it is not, the view neither polls nor reloads. Leave it out when it always is. */
  visible?(): boolean
  /**
   * True when what is typed here travels over a connection anyone on the network could read (a web page on plain http that is not
   * on this machine). The accounts screen warns before it asks for a token. Leave it out when the connection is private, as the TUI's is.
   */
  insecure?(): boolean
  /** Renders markdown. A host without syntax highlighting shows the text as it is. */
  Markdown(props: { content: string; streaming?: boolean }): JSX.Element
}
