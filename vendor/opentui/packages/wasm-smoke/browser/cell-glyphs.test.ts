import { describe, expect, test } from "bun:test"
import { glyphFor, isDrawn, patchCellGlyphs, type CellBox } from "./cell-glyphs.ts"

const cp = (text: string) => text.codePointAt(0)!

/** The cell at (col, row) for a font metric of width x height CSS px, edges snapped like the renderer does. */
function cellAt(col: number, row: number, width: number, height: number, dpr: number): CellBox {
  const edge = (css: number) => Math.round(css * dpr)
  return { x0: edge(col * width), y0: edge(row * height), x1: edge((col + 1) * width), y1: edge((row + 1) * height), dpr }
}

/** Paints a glyph into a pixel grid and returns it, so shapes can be compared as pictures. */
function paint(codepoint: number, box: CellBox, grid: Map<string, number>) {
  const glyph = glyphFor(codepoint, box)
  if (!glyph) throw new Error("not drawn")
  for (const r of glyph.rects)
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) grid.set(`${x},${y}`, r.alpha)
}

describe("block elements fill whole cells", () => {
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    test(`a column of █ has no seam at ${dpr}x`, () => {
      const grid = new Map<string, number>()
      for (let row = 3; row < 9; row++) paint(cp("█"), cellAt(10, row, 13, 15, dpr), grid)
      const box0 = cellAt(10, 3, 13, 15, dpr)
      const box1 = cellAt(10, 8, 13, 15, dpr)
      for (let y = box0.y0; y < box1.y1; y++) for (let x = box0.x0; x < box0.x1; x++) expect(grid.get(`${x},${y}`)).toBe(1)
      // And nothing outside the column.
      expect(grid.size).toBe((box0.x1 - box0.x0) * (box1.y1 - box0.y0))
    })

    test(`a row of █ has no seam at ${dpr}x`, () => {
      const grid = new Map<string, number>()
      for (let col = 0; col < 7; col++) paint(cp("█"), cellAt(col, 2, 13, 15, dpr), grid)
      const a = cellAt(0, 2, 13, 15, dpr)
      const b = cellAt(6, 2, 13, 15, dpr)
      expect(grid.size).toBe((b.x1 - a.x0) * (a.y1 - a.y0))
    })
  }

  test("half and lower blocks cover the right part of the cell", () => {
    const box = cellAt(2, 4, 13, 15, 1)
    const area = (ch: string) => glyphFor(cp(ch), box)!.rects.reduce((sum, r) => sum + r.w * r.h, 0)
    const full = (box.x1 - box.x0) * (box.y1 - box.y0)
    expect(area("█")).toBe(full)
    expect(area("▀")).toBe(13 * Math.round(15 * 0.5))
    expect(area("▄")).toBe(13 * (15 - Math.round(15 * 0.5)))
    expect(area("▌")).toBe(Math.round(13 * 0.5) * 15)
    expect(area("▐")).toBe((13 - Math.round(13 * 0.5)) * 15)
    // ▁ to █ grow from the bottom in eighths and never shrink.
    const heights = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"].map((ch) => glyphFor(cp(ch), box)!.rects[0]!.h)
    expect(heights).toEqual([...heights].sort((a, b) => a - b))
    expect(heights.at(-1)).toBe(15)
  })

  test("▄ sits on the bottom edge and ▀ on the top edge", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    const lower = glyphFor(cp("▄"), box)!.rects[0]!
    const upper = glyphFor(cp("▀"), box)!.rects[0]!
    expect(lower.y + lower.h).toBe(box.y1)
    expect(upper.y).toBe(box.y0)
  })

  test("shades are a full cell at partial alpha", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    expect(glyphFor(cp("░"), box)!.rects[0]!.alpha).toBe(0.25)
    expect(glyphFor(cp("▒"), box)!.rects[0]!.alpha).toBe(0.5)
    expect(glyphFor(cp("▓"), box)!.rects[0]!.alpha).toBe(0.75)
  })

  test("quadrants tile the cell without overlap", () => {
    const box = cellAt(1, 1, 13, 15, 1)
    const all = new Map<string, number>()
    for (const ch of ["▘", "▝", "▖", "▗"]) paint(cp(ch), box, all)
    expect(all.size).toBe((box.x1 - box.x0) * (box.y1 - box.y0))
  })
})

describe("box-drawing lines meet at the cell edges", () => {
  for (const dpr of [1, 1.5, 2]) {
    test(`─ continues across neighbouring cells at ${dpr}x`, () => {
      const grid = new Map<string, number>()
      for (let col = 0; col < 6; col++) paint(cp("─"), cellAt(col, 5, 13, 15, dpr), grid)
      const a = cellAt(0, 5, 13, 15, dpr)
      const b = cellAt(5, 5, 13, 15, dpr)
      const rows = new Set([...grid.keys()].map((key) => key.split(",")[1]))
      // One line, the same thickness over its whole length, and every pixel of its length is filled.
      expect(rows.size).toBe(Math.max(1, Math.round(dpr)))
      expect(grid.size).toBe((b.x1 - a.x0) * rows.size)
    })

    test(`│ continues down neighbouring cells at ${dpr}x`, () => {
      const grid = new Map<string, number>()
      for (let row = 0; row < 6; row++) paint(cp("│"), cellAt(4, row, 13, 15, dpr), grid)
      const a = cellAt(4, 0, 13, 15, dpr)
      const b = cellAt(4, 5, 13, 15, dpr)
      const cols = new Set([...grid.keys()].map((key) => key.split(",")[0]))
      expect(cols.size).toBe(Math.max(1, Math.round(dpr)))
      expect(grid.size).toBe((b.y1 - a.y0) * cols.size)
    })
  }

  test("a corner joins its two arms with no notch", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    const grid = new Map<string, number>()
    paint(cp("┌"), box, grid)
    // The right arm reaches the right edge, the down arm the bottom edge, and they share the corner pixel.
    const cx = Math.floor((13 - 1) / 2)
    const cy = Math.floor((15 - 1) / 2)
    expect(grid.has(`${cx},${cy}`)).toBe(true)
    expect(grid.has(`${box.x1 - 1},${cy}`)).toBe(true)
    expect(grid.has(`${cx},${box.y1 - 1}`)).toBe(true)
    expect(grid.has(`${box.x0},${cy}`)).toBe(false)
    expect(grid.has(`${cx},${box.y0}`)).toBe(false)
  })

  test("a cross fills all four arms", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    const grid = new Map<string, number>()
    paint(cp("┼"), box, grid)
    // A 1 px stroke is centred with floor((size - 1) / 2): column 6 of 13, row 7 of 15.
    const cx = Math.floor((13 - 1) / 2)
    const cy = Math.floor((15 - 1) / 2)
    expect(grid.has(`${box.x0},${cy}`)).toBe(true)
    expect(grid.has(`${box.x1 - 1},${cy}`)).toBe(true)
    expect(grid.has(`${cx},${box.y0}`)).toBe(true)
    expect(grid.has(`${cx},${box.y1 - 1}`)).toBe(true)
    // And nothing else: 13 + 15 - 1 pixels.
    expect(grid.size).toBe(13 + 15 - 1)
  })

  test("heavy lines are twice as thick as light ones", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    expect(glyphFor(cp("━"), box)!.rects[0]!.h).toBe(2 * glyphFor(cp("─"), box)!.rects[0]!.h)
    expect(glyphFor(cp("┃"), box)!.rects[0]!.w).toBe(2 * glyphFor(cp("│"), box)!.rects[0]!.w)
  })

  test("rounded corners are arcs, not rectangles", () => {
    const box = cellAt(0, 0, 13, 15, 1)
    for (const ch of ["╭", "╮", "╯", "╰"]) {
      const glyph = glyphFor(cp(ch), box)!
      expect(glyph.rects).toEqual([])
      expect(glyph.arc).toBeDefined()
    }
    expect(glyphFor(cp("╭"), box)!.arc!.sides).toBe("right-down")
    expect(glyphFor(cp("╯"), box)!.arc!.sides).toBe("left-up")
  })
})

describe("what is and is not drawn here", () => {
  test("letters, spaces and other symbols are left to the text renderer", () => {
    for (const ch of ["a", " ", "●", "✓", "▶", "·", "│x"[0]!]) expect(isDrawn(cp(ch)) || ch === "│").toBe(ch === "│")
    expect(glyphFor(cp("a"), cellAt(0, 0, 13, 15, 1))).toBeUndefined()
  })

  test("the characters OpenTUI's borders and scrollbars use are all covered", () => {
    for (const ch of "─│┌┐└┘├┤┬┴┼╭╮╯╰━┃┏┓┗┛▀▄█▌▐░▒▓") expect(isDrawn(cp(ch))).toBe(true)
  })
})

describe("patching a renderer", () => {
  function fake() {
    const calls: string[] = []
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      globalAlpha: 1,
      fillRect: (x: number, y: number, w: number, h: number) => calls.push(`fill ${x} ${y} ${w} ${h} ${ctx.fillStyle} a${ctx.globalAlpha}`),
      beginPath: () => calls.push("path"),
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      stroke: () => calls.push("stroke"),
    }
    const text: string[] = []
    const renderer = {
      ctx: ctx as unknown as CanvasRenderingContext2D,
      metrics: { width: 13, height: 15 },
      theme: { selectionForeground: "sel" },
      devicePixelRatio: 1,
      rgbToCSS: (r: number, g: number, b: number) => `rgb(${r},${g},${b})`,
      isInSelection: () => false,
      renderCellText: (cell: { codepoint: number }) => void text.push(String.fromCodePoint(cell.codepoint)),
    }
    return { renderer, calls, text }
  }
  const cell = (ch: string, extra: object = {}) => ({ codepoint: cp(ch), grapheme_len: 0, flags: 0, width: 1, fg_r: 1, fg_g: 2, fg_b: 3, bg_r: 4, bg_g: 5, bg_b: 6, ...extra })

  test("█ becomes one exact rectangle in the cell's foreground colour", () => {
    const { renderer, calls, text } = fake()
    patchCellGlyphs(renderer as never)
    renderer.renderCellText(cell("█") as never, 2, 3)
    expect(calls).toEqual(["fill 26 45 13 15 rgb(1,2,3) a1"])
    expect(text).toEqual([])
  })

  test("other characters still go to the original text renderer", () => {
    const { renderer, calls, text } = fake()
    patchCellGlyphs(renderer as never)
    renderer.renderCellText(cell("a") as never, 0, 0)
    renderer.renderCellText(cell("█", { grapheme_len: 2 }) as never, 0, 0)
    expect(calls).toEqual([])
    expect(text).toEqual(["a", "█"])
  })

  test("inverse video swaps the colour, faint halves the alpha, invisible draws nothing here", () => {
    const { renderer, calls, text } = fake()
    patchCellGlyphs(renderer as never)
    renderer.renderCellText(cell("█", { flags: 16 }) as never, 0, 0)
    renderer.renderCellText(cell("█", { flags: 128 }) as never, 0, 0)
    expect(calls[0]).toBe("fill 0 0 13 15 rgb(4,5,6) a1")
    expect(calls[1]).toBe("fill 0 0 13 15 rgb(1,2,3) a0.5")
    renderer.renderCellText(cell("█", { flags: 32 }) as never, 0, 0)
    expect(text).toEqual(["█"])
  })

  test("the returned function restores the original", () => {
    const { renderer, text } = fake()
    const original = renderer.renderCellText
    const restore = patchCellGlyphs(renderer as never)
    expect(renderer.renderCellText).not.toBe(original)
    restore()
    expect(renderer.renderCellText).toBe(original)
    renderer.renderCellText(cell("█") as never, 0, 0)
    expect(text).toEqual(["█"])
  })
})
