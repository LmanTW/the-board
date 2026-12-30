import { describe, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { createRoot } from "solid-js"
import { followScheme, hexOf, palettes, reactive, schemeOf, type SchemeQuery } from "../src/web/theme.ts"
import { PAGE_CSS, boardPage } from "../src/web/serve-hook.ts"

const luminance = (color: RGBA) => {
  const [r, g, b] = color.toInts().map((n) => {
    const s = n / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: RGBA, b: RGBA) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** A stand-in for matchMedia("(prefers-color-scheme: light)") that the test can flip. */
const fakeQuery = (matches: boolean) => {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  const query: SchemeQuery & { flip(to: boolean): void; count(): number } = {
    matches,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
    flip(to) {
      query.matches = to
      listeners.forEach((listener) => listener({ matches: to }))
    },
    count: () => listeners.size,
  }
  return query
}

describe("the palettes", () => {
  test("every text color has at least 4.5:1 against its own page, in both schemes", () => {
    for (const scheme of ["dark", "light"] as const) {
      const p = palettes[scheme]
      for (const [name, color] of Object.entries({ base: p.text.base, muted: p.text.muted, selected: p.selected.text, action: p.action, info: p.info, success: p.success, warning: p.warning, error: p.error }))
        expect([scheme, name, contrast(color, p.background) >= 4.5]).toEqual([scheme, name, true])
      expect(contrast(p.focused.text, p.focused.background)).toBeGreaterThanOrEqual(4.5)
    }
  })
  test("the light page is light and the dark page is dark", () => {
    expect(luminance(palettes.light.background)).toBeGreaterThan(0.8)
    expect(luminance(palettes.dark.background)).toBeLessThan(0.05)
    expect(luminance(palettes.light.text.base)).toBeLessThan(0.05)
  })
  test("both have the same shape, scrollbars included", () => {
    expect(Object.keys(palettes.light).sort()).toEqual(Object.keys(palettes.dark).sort())
    expect(Object.keys(palettes.light.scrollbar!)).toEqual(Object.keys(palettes.dark.scrollbar!))
  })
  test("hexOf writes a color as #rrggbb", () => {
    expect(hexOf(RGBA.fromHex("#7699fe"))).toBe("#7699fe")
    expect(hexOf(palettes.dark.background)).toBe("#080808")
  })
})

describe("reactive", () => {
  test("every color is read from the current palette each time, at any depth", () => {
    let current = palettes.dark
    const theme = reactive(() => current)
    expect(theme.text.base).toBe(palettes.dark.text.base)
    expect(theme.selected.text).toBe(palettes.dark.selected.text)
    expect(theme.scrollbar!.thumb).toBe(palettes.dark.scrollbar!.thumb)
    current = palettes.light
    expect(theme.text.base).toBe(palettes.light.text.base)
    expect(theme.border).toBe(palettes.light.border)
    expect(theme.scrollbar!.thumb).toBe(palettes.light.scrollbar!.thumb)
  })
})

describe("followScheme", () => {
  test("light only when the browser asks for it", () => {
    expect(schemeOf(true)).toBe("light")
    expect(schemeOf(false)).toBe("dark")
  })
  test("it starts with the browser's setting, and follows it both ways, live", () => {
    createRoot((dispose) => {
      const query = fakeQuery(true)
      const follow = followScheme(query)
      expect(follow.scheme()).toBe("light")
      expect(follow.theme.background).toBe(palettes.light.background)
      query.flip(false)
      expect(follow.scheme()).toBe("dark")
      expect(follow.theme.background).toBe(palettes.dark.background)
      query.flip(true)
      expect(follow.theme.text.base).toBe(palettes.light.text.base)
      follow.dispose()
      dispose()
    })
  })
  test("subscribe is told at once and on each real change, not on a repeat, and can stop", () => {
    createRoot((dispose) => {
      const query = fakeQuery(false)
      const follow = followScheme(query)
      const seen: string[] = []
      const stop = follow.subscribe((s) => void seen.push(s))
      query.flip(false)
      query.flip(true)
      query.flip(true)
      query.flip(false)
      expect(seen).toEqual(["dark", "light", "dark"])
      stop()
      query.flip(true)
      expect(seen).toEqual(["dark", "light", "dark"])
      follow.dispose()
      expect(query.count()).toBe(0)
      dispose()
    })
  })
  test("with no browser it is dark", () => {
    createRoot((dispose) => {
      expect(followScheme(undefined).scheme()).toBe("dark")
      dispose()
    })
  })
})

describe("the page", () => {
  const page = boardPage("/api/board/")
  test("the browser draws the first frame in its own scheme, and the page's colors come from variables", () => {
    expect(page).toContain('<meta name="color-scheme" content="dark light">')
    expect(page).toContain(PAGE_CSS)
    expect(page).not.toContain("background:#080808;overflow")
    expect(page).toContain("var(--board-muted)")
  })
  test("light variables apply for the browser's preference, and data-scheme overrides it either way", () => {
    expect(PAGE_CSS).toContain("@media (prefers-color-scheme:light)")
    expect(PAGE_CSS).toContain(":root[data-scheme=dark]")
    expect(PAGE_CSS).toContain(":root[data-scheme=light]")
    expect(PAGE_CSS).toContain("#ffffff")
  })
})
