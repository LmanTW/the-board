// Sizes the terminal to fill its container with whole cells, nothing reserved.
//
// ghostty-web's FitAddon subtracts 15 px for a scrollbar of its own and rounds down, so the grid stops short of
// the window edge. This page never shows that scrollbar: OpenTUI draws its scrollbars as cells inside the grid, and
// the application owns scrolling. Here the last column therefore sits at the window edge, so a scrollbar the
// application draws in its last column is the window's scrollbar, as in a real terminal.

interface TerminalLike {
  cols: number
  rows: number
  element?: HTMLElement
  renderer?: { getMetrics(): { width: number; height: number } }
  resize(cols: number, rows: number): void
}

/** Whole cells that fit in the box, or undefined while the font is not measured yet. */
export function cellsFor(width: number, height: number, cell: { width: number; height: number }) {
  if (!(cell.width > 0) || !(cell.height > 0) || !(width > 0) || !(height > 0)) return undefined
  // A cell can be a fraction of a CSS pixel (exactly a whole number of device pixels), so a container that is exactly N
  // cells wide divides to N minus a rounding error and would lose a column. The epsilon is far below one pixel.
  const EPSILON = 1e-6
  return { cols: Math.max(2, Math.floor(width / cell.width + EPSILON)), rows: Math.max(1, Math.floor(height / cell.height + EPSILON)) }
}

export function fitTerminal(terminal: TerminalLike, container: HTMLElement) {
  const apply = () => {
    const metrics = terminal.renderer?.getMetrics()
    if (!metrics) return
    const size = cellsFor(container.clientWidth, container.clientHeight, metrics)
    if (size && (size.cols !== terminal.cols || size.rows !== terminal.rows)) terminal.resize(size.cols, size.rows)
  }
  apply()
  // Resizes arrive in bursts while a window is dragged; one pass per animation frame is enough.
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(apply)
  })
  observer.observe(container)
  return {
    apply,
    dispose() {
      cancelAnimationFrame(frame)
      observer.disconnect()
    },
  }
}
