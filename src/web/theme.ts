import { RGBA } from "@opentui/core"
import { createSignal } from "solid-js"
import type { BoardTheme, DialogTheme } from "../view/host.js"

export type Scheme = "dark" | "light"
export type Palette = BoardTheme & DialogTheme

const rgb = (hex: string) => RGBA.fromHex(hex)
const transparent = RGBA.fromInts(0, 0, 0, 0)

/**
 * OpenCode's default theme ("opencode") as the installed OpenCode (v2.4.3) ships it, resolved by hand: the dark values are the
 * ones the real TUI draws with (checked against a truecolor capture of the board panel: text #ffffff, panel #141414 on an
 * OpenCode page of #080808, focused row #23344b). The board is that panel, so `background` is the panel's color. OpenCode's
 * dialog is `raised.base` and its footer and toasts `raised.high`; it dims what is behind a dialog, which is what sets it apart. In that theme a selected board row only changes its text color and keeps a transparent
 * background, and the plain "action" text is the base text color.
 */
const dark: Palette = {
  text: { base: rgb("#ffffff"), muted: rgb("#808080") },
  selected: { text: rgb("#7699fe"), background: transparent },
  background: rgb("#141414"),
  raised: { base: rgb("#141414"), high: rgb("#202020") },
  focused: { text: rgb("#ffffff"), background: rgb("#23344b") },
  action: rgb("#ffffff"),
  info: rgb("#7699fe"),
  success: rgb("#9ee77a"),
  warning: rgb("#f5a742"),
  error: rgb("#ef6c6c"),
  border: rgb("#484848"),
  scrollbar: { track: rgb("#202020"), thumb: rgb("#606060") },
}

/**
 * The same roles on a light page. The panel, the text and the border are the theme's own light values. Its light
 * accents (green #62ec62, blue #6c8ffe) are 1.8:1 and 3:1 on white, so the colored texts keep darker shades of the same hues
 * (at least 4.5:1, as the dark ones have).
 */
const light: Palette = {
  text: { base: rgb("#101010"), muted: rgb("#6b6b6b") },
  selected: { text: rgb("#3b5fd6"), background: transparent },
  background: rgb("#f2f2f2"),
  raised: { base: rgb("#f2f2f2"), high: rgb("#eeeeee") },
  focused: { text: rgb("#101010"), background: rgb("#d3ddf8") },
  action: rgb("#101010"),
  info: rgb("#3b5fd6"),
  success: rgb("#2f7d32"),
  warning: rgb("#8f5706"),
  error: rgb("#c62828"),
  border: rgb("#b8b8b8"),
  scrollbar: { track: rgb("#e6e6e6"), thumb: rgb("#a0a0a0") },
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
