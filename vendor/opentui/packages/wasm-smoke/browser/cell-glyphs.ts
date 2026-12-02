// Draws block elements and box-drawing lines as exact rectangles, as a real terminal does.
//
// ghostty-web paints every cell with ctx.fillText. A "█" then fills only the font's glyph box: a few pixels short of
// the cell on every side, so a scrollbar thumb of several cells shows seams, and "─" and "│" rules look dashed or
// broken at corners. Here these characters are computed in device pixels from the cell's own edges, so neighbouring
// cells meet exactly at any pixel ratio. Everything else is left to ghostty-web.

export interface Rect {
  x: number
  y: number
  w: number
  h: number
  /** 1 unless the character is a shade (░ ▒ ▓). */
  alpha: number
}

/** A rounded corner: a line from one cell edge to another through the cell centre, drawn as a curve. */
export interface Arc {
  /** Which two sides the curve joins. */
  sides: "right-down" | "left-down" | "right-up" | "left-up"
}

export interface CellBox {
  /** Cell edges in device pixels, already snapped. */
  x0: number
  y0: number
  x1: number
  y1: number
  /** Device pixels per CSS pixel. */
  dpr: number
}

export type Glyph = { rects: Rect[]; arc?: undefined } | { rects: []; arc: Arc }

/** Left, right, up, down weights of a line character: 0 none, 1 light, 2 heavy. */
type Arms = readonly [number, number, number, number]

const LINES: Record<number, Arms> = {
  0x2500: [1, 1, 0, 0], // ─
  0x2501: [2, 2, 0, 0], // ━
  0x2502: [0, 0, 1, 1], // │
  0x2503: [0, 0, 2, 2], // ┃
  0x250c: [0, 1, 0, 1], // ┌
  0x250f: [0, 2, 0, 2], // ┏
  0x2510: [1, 0, 0, 1], // ┐
  0x2513: [2, 0, 0, 2], // ┓
  0x2514: [0, 1, 1, 0], // └
  0x2517: [0, 2, 2, 0], // ┗
  0x2518: [1, 0, 1, 0], // ┘
  0x251b: [2, 0, 2, 0], // ┛
  0x251c: [0, 1, 1, 1], // ├
  0x2523: [0, 2, 2, 2], // ┣
  0x2524: [1, 0, 1, 1], // ┤
  0x252b: [2, 0, 2, 2], // ┫
  0x252c: [1, 1, 0, 1], // ┬
  0x2533: [2, 2, 0, 2], // ┳
  0x2534: [1, 1, 1, 0], // ┴
  0x253b: [2, 2, 2, 0], // ┻
  0x253c: [1, 1, 1, 1], // ┼
  0x254b: [2, 2, 2, 2], // ╋
  0x2574: [1, 0, 0, 0], // ╴
  0x2575: [0, 0, 1, 0], // ╵
  0x2576: [0, 1, 0, 0], // ╶
  0x2577: [0, 0, 0, 1], // ╷
}

const ARCS: Record<number, Arc["sides"]> = {
  0x256d: "right-down", // ╭
  0x256e: "left-down", // ╮
  0x256f: "left-up", // ╯
  0x2570: "right-up", // ╰
}

/** Quadrant bits for U+2596..U+259F: upper-left, upper-right, lower-left, lower-right. */
const QUADRANTS: Record<number, readonly [boolean, boolean, boolean, boolean]> = {
  0x2596: [false, false, true, false],
  0x2597: [false, false, false, true],
  0x2598: [true, false, false, false],
  0x2599: [true, false, true, true],
  0x259a: [true, false, false, true],
  0x259b: [true, true, true, false],
  0x259c: [true, true, false, true],
  0x259d: [false, true, false, false],
  0x259e: [false, true, true, false],
  0x259f: [false, true, true, true],
}

/** True for the characters this module draws itself. */
export function isDrawn(codepoint: number) {
  return (codepoint >= 0x2580 && codepoint <= 0x259f) || codepoint in LINES || codepoint in ARCS
}

/** Line thickness in device pixels: one for light lines, twice that for heavy ones. */
function thickness(weight: number, dpr: number) {
  const light = Math.max(1, Math.round(dpr))
  return weight >= 2 ? light * 2 : light
}

const rect = (x0: number, y0: number, x1: number, y1: number, alpha = 1): Rect => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, alpha })

/** The shapes of one character in one cell, or undefined when ghostty-web should draw it as text. */
export function glyphFor(codepoint: number, cell: CellBox): Glyph | undefined {
  const { x0, y0, x1, y1, dpr } = cell
  const w = x1 - x0
  const h = y1 - y0
  // Fractions of the cell snap to whole device pixels from the same edges, so two cells never leave a gap.
  const fx = (f: number) => x0 + Math.round(w * f)
  const fy = (f: number) => y0 + Math.round(h * f)

  if (codepoint >= 0x2580 && codepoint <= 0x259f) {
    if (codepoint === 0x2580) return { rects: [rect(x0, y0, x1, fy(0.5))] }
    if (codepoint >= 0x2581 && codepoint <= 0x2588) return { rects: [rect(x0, fy(1 - (codepoint - 0x2580) / 8), x1, y1)] }
    if (codepoint >= 0x2589 && codepoint <= 0x258f) return { rects: [rect(x0, y0, fx((0x2590 - codepoint) / 8), y1)] }
    if (codepoint === 0x2590) return { rects: [rect(fx(0.5), y0, x1, y1)] }
    if (codepoint >= 0x2591 && codepoint <= 0x2593) return { rects: [rect(x0, y0, x1, y1, (codepoint - 0x2590) / 4)] }
    if (codepoint === 0x2594) return { rects: [rect(x0, y0, x1, fy(1 / 8))] }
    if (codepoint === 0x2595) return { rects: [rect(fx(7 / 8), y0, x1, y1)] }
    const quadrants = QUADRANTS[codepoint]
    if (!quadrants) return undefined
    const mx = fx(0.5)
    const my = fy(0.5)
    const boxes: Rect[] = []
    if (quadrants[0]) boxes.push(rect(x0, y0, mx, my))
    if (quadrants[1]) boxes.push(rect(mx, y0, x1, my))
    if (quadrants[2]) boxes.push(rect(x0, my, mx, y1))
    if (quadrants[3]) boxes.push(rect(mx, my, x1, y1))
    return { rects: boxes }
  }

  const arc = ARCS[codepoint]
  if (arc) return { rects: [], arc: { sides: arc } }

  const arms = LINES[codepoint]
  if (!arms) return undefined
  const [left, right, up, down] = arms
  // The strokes cross at the cell centre. The vertical stroke is as thick as the heavier of its two arms, and so on.
  const tv = thickness(Math.max(up, down), dpr)
  const th = thickness(Math.max(left, right), dpr)
  const vx0 = x0 + Math.floor((w - tv) / 2)
  const vx1 = vx0 + tv
  const hy0 = y0 + Math.floor((h - th) / 2)
  const hy1 = hy0 + th
  const out: Rect[] = []
  // Each arm runs to the cell edge and into the crossing, so corners and junctions have no notch.
  const crossX0 = up || down ? vx0 : fx(0.5)
  const crossX1 = up || down ? vx1 : fx(0.5)
  const crossY0 = left || right ? hy0 : fy(0.5)
  const crossY1 = left || right ? hy1 : fy(0.5)
  if (left) {
    const t = thickness(left, dpr)
    const top = y0 + Math.floor((h - t) / 2)
    out.push(rect(x0, top, crossX1, top + t))
  }
  if (right) {
    const t = thickness(right, dpr)
    const top = y0 + Math.floor((h - t) / 2)
    out.push(rect(crossX0, top, x1, top + t))
  }
  if (up) {
    const t = thickness(up, dpr)
    const lx = x0 + Math.floor((w - t) / 2)
    out.push(rect(lx, y0, lx + t, crossY1))
  }
  if (down) {
    const t = thickness(down, dpr)
    const lx = x0 + Math.floor((w - t) / 2)
    out.push(rect(lx, crossY0, lx + t, y1))
  }
  return { rects: out }
}

interface RendererLike {
  ctx: CanvasRenderingContext2D
  metrics: { width: number; height: number }
  theme: { selectionForeground: string }
  devicePixelRatio: number
  rgbToCSS(r: number, g: number, b: number): string
  isInSelection(col: number, row: number): boolean
  renderCellText(cell: CellLike, col: number, row: number): void
}

interface CellLike {
  codepoint: number
  grapheme_len: number
  flags: number
  width: number
  fg_r: number
  fg_g: number
  fg_b: number
  bg_r: number
  bg_g: number
  bg_b: number
}

const INVERSE = 16
const INVISIBLE = 32
const FAINT = 128

/** Replaces the renderer's cell painting for the characters above. Returns a function that puts the original back. */
export function patchCellGlyphs(renderer: RendererLike) {
  const original = renderer.renderCellText
  renderer.renderCellText = function (this: RendererLike, cell, col, row) {
    if (cell.grapheme_len > 0 || cell.flags & INVISIBLE || !isDrawn(cell.codepoint)) return original.call(this, cell, col, row)
    const dpr = this.devicePixelRatio || 1
    const { width, height } = this.metrics
    // The cell's edges in device pixels. The same absolute positions are rounded for every cell, so neighbours share edges.
    const edge = (css: number) => Math.round(css * dpr)
    const box: CellBox = {
      x0: edge(col * width),
      y0: edge(row * height),
      x1: edge((col + cell.width) * width),
      y1: edge((row + 1) * height),
      dpr,
    }
    const glyph = glyphFor(cell.codepoint, box)
    if (!glyph) return original.call(this, cell, col, row)
    const ctx = this.ctx
    let color: string
    if (this.isInSelection(col, row)) color = this.theme.selectionForeground
    else if (cell.flags & INVERSE) color = this.rgbToCSS(cell.bg_r, cell.bg_g, cell.bg_b)
    else color = this.rgbToCSS(cell.fg_r, cell.fg_g, cell.fg_b)
    const faint = cell.flags & FAINT ? 0.5 : 1
    ctx.fillStyle = color
    for (const piece of glyph.rects) {
      ctx.globalAlpha = piece.alpha * faint
      ctx.fillRect(piece.x / dpr, piece.y / dpr, piece.w / dpr, piece.h / dpr)
    }
    if (glyph.arc) {
      ctx.globalAlpha = faint
      ctx.strokeStyle = color
      ctx.lineWidth = thickness(1, dpr) / dpr
      const x0 = box.x0 / dpr
      const x1 = box.x1 / dpr
      const y0 = box.y0 / dpr
      const y1 = box.y1 / dpr
      // Line centres sit on half device pixels so a one-pixel stroke stays crisp.
      const half = 0.5 / dpr
      const cx = Math.floor((x0 + x1) / 2 * dpr) / dpr + half
      const cy = Math.floor((y0 + y1) / 2 * dpr) / dpr + half
      const radius = Math.min(x1 - x0, y1 - y0) / 2
      const sides = glyph.arc.sides
      const fromX = sides.startsWith("right") ? x1 : x0
      const toY = sides.endsWith("down") ? y1 : y0
      const dx = sides.startsWith("right") ? 1 : -1
      const dy = sides.endsWith("down") ? 1 : -1
      ctx.beginPath()
      ctx.moveTo(fromX, cy)
      ctx.lineTo(cx + dx * radius, cy)
      ctx.quadraticCurveTo(cx, cy, cx, cy + dy * radius)
      ctx.lineTo(cx, toY)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  return () => {
    renderer.renderCellText = original
  }
}
