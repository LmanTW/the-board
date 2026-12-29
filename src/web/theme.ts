import { RGBA } from "@opentui/core"
import { createSignal } from "solid-js"
import type { BoardTheme, DialogTheme } from "../view/host.js"

export type Scheme = "dark" | "light"
export type Palette = BoardTheme & DialogTheme

const rgb = (hex: string) => RGBA.fromHex(hex)
const transparent = RGBA.fromInts(0, 0, 0, 0)

/**
 * OpenCode's default theme ("opencode", dark), resolved from packages/tui/src/theme/assets/v2/opencode.json of v2.3.2, so the
 * page looks like the TUI. In that theme a selected board row only changes its text color and keeps a transparent
 * background, and the plain "action" text is the base text color.
 */
const dark: Palette = {
  text: { base: rgb("#eeeeee"), muted: rgb("#808080") },
  selected: { text: rgb("#fab283"), background: transparent },
  background: rgb("#0a0a0a"),
  raised: { base: rgb("#141414"), high: rgb("#1e1e1e") },
  focused: { text: rgb("#0a0a0a"), background: rgb("#fab283") },
  action: rgb("#eeeeee"),
  info: rgb("#56b6c2"),
  success: rgb("#7fd88f"),
  warning: rgb("#f5a742"),
  error: rgb("#e06c75"),
  border: rgb("#484848"),
  scrollbar: { track: rgb("#252527"), thumb: rgb("#9a9ea3") },
}

/** The same roles on a light page. Every colored text keeps at least 4.5:1 against the background, as the dark ones do. */
const light: Palette = {
  text: { base: rgb("#1a1a1a"), muted: rgb("#6b6b6b") },
  selected: { text: rgb("#b45309"), background: transparent },
  background: rgb("#fafafa"),
  raised: { base: rgb("#ffffff"), high: rgb("#f0f0f0") },
  focused: { text: rgb("#ffffff"), background: rgb("#b45309") },
  action: rgb("#1a1a1a"),
  info: rgb("#0e7490"),
  success: rgb("#2f7d32"),
  warning: rgb("#a16207"),
  error: rgb("#c62828"),
  border: rgb("#b0b0b0"),
  scrollbar: { track: rgb("#e4e4e4"), thumb: rgb("#8a8a8a") },
}

export const palettes: Record<Scheme, Palette> = { dark, light }

/** The `#rrggbb` of a color, for the parts of the page that are CSS and not cells. */
export const hexOf = (color: RGBA) => `#${color.toInts().slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("")}`

/** The browser's wish: light when it asks for it, dark otherwise (also where it says nothing or there is no browser). */
export const schemeOf = (prefersLight: boolean): Scheme => (prefersLight ? "light" : "dark")

/**
 * A palette whose every color is read from `current()` each time it is asked for. Read inside a Solid expression (a prop, an
 * effect), it makes that expression run again when `current()` changes. The shape is the one of the dark palette.
 */
export function reactive<T extends object>(current: () => T, path: string[] = []): T {
  const sample = path.reduce((object: any, key) => object[key], current()) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(sample)) {
    if (sample[key] instanceof RGBA) Object.defineProperty(out, key, { enumerable: true, get: () => [...path, key].reduce((object: any, name) => object[name], current()) })
    else out[key] = reactive(current, [...path, key])
  }
  return out as T
}

/** The part of a browser's `matchMedia("(prefers-color-scheme: light)")` the tracker uses. */
export interface SchemeQuery {
  matches: boolean
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void
  removeEventListener(type: "change", listener: (event: { matches: boolean }) => void): void
}

// This project is compiled without DOM types, so the browser's matchMedia is read off the global object.
const browserQuery = (): SchemeQuery | undefined => {
  const match = (globalThis as { matchMedia?: (query: string) => SchemeQuery }).matchMedia
  return typeof match === "function" ? match.call(globalThis, "(prefers-color-scheme: light)") : undefined
}

/** Follows the browser's color scheme, live: `theme` changes color when the setting does, and `subscribe` tells the rest of the page. */
export function followScheme(query: SchemeQuery | undefined = browserQuery()) {
  const [scheme, setScheme] = createSignal<Scheme>(schemeOf(query?.matches ?? false))
  const listeners = new Set<(scheme: Scheme) => void>()
  const onChange = (event: { matches: boolean }) => {
    const next = schemeOf(event.matches)
    if (next === scheme()) return
    setScheme(next)
    listeners.forEach((listener) => listener(next))
  }
  query?.addEventListener("change", onChange)
  return {
    scheme,
    theme: reactive<Palette>(() => palettes[scheme()]),
    /** Calls `listener` now with the current scheme, and again on every change. Returns the way to stop. */
    subscribe(listener: (scheme: Scheme) => void) {
      listeners.add(listener)
      listener(scheme())
      return () => void listeners.delete(listener)
    },
    dispose: () => query?.removeEventListener("change", onChange),
  }
}
