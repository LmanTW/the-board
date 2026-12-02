// ghostty-web draws the terminal and tracks which mouse modes the application asked for, but it never sends mouse
// events to the application: it keeps the mouse for selection, links and its scrollbar. This forwards them as SGR
// (mode 1006) reports, the way a desktop terminal does, whenever the application has turned mouse tracking on.
// Hold Shift to select text instead, as in other terminals.

import { createWheelAccumulator, wheelLines } from "./wheel.ts"

interface TerminalLike {
  element?: HTMLElement
  renderer?: { getMetrics(): { width: number; height: number } }
  cols: number
  rows: number
  hasMouseTracking(): boolean
  /** Returns true from the handler to stop ghostty-web's own wheel handling (its scrollback, or arrow keys on the alternate screen). */
  attachCustomWheelEventHandler?(handler: (event: WheelEvent) => boolean): void
}

export function forwardMouse(terminal: TerminalLike, send: (report: string) => void) {
  const host = terminal.element
  if (!host) throw new Error("Open the terminal before forwarding its mouse")

  // `clamp` maps a point in the margin past the grid to the nearest cell, instead of reporting nothing.
  const cellAt = (event: MouseEvent, clamp = false) => {
    const canvas = host.querySelector("canvas") ?? host
    const rect = canvas.getBoundingClientRect()
    const metrics = terminal.renderer?.getMetrics()
    if (!metrics || metrics.width === 0 || metrics.height === 0) return undefined
    let column = Math.floor((event.clientX - rect.left) / metrics.width) + 1
    let row = Math.floor((event.clientY - rect.top) / metrics.height) + 1
    if (clamp) {
      column = Math.min(Math.max(column, 1), terminal.cols)
      row = Math.min(Math.max(row, 1), terminal.rows)
    }
    if (column < 1 || row < 1 || column > terminal.cols || row > terminal.rows) return undefined
    return { column, row }
  }

  const modifiers = (event: MouseEvent) => (event.shiftKey ? 4 : 0) | (event.altKey ? 8 : 0) | (event.ctrlKey ? 16 : 0)
  const report = (code: number, cell: { column: number; row: number }, release = false) =>
    send(`\x1b[<${code};${cell.column};${cell.row}${release ? "m" : "M"}`)

  let pressed: number | undefined
  let last = ""

  const wanted = (event: MouseEvent) => !event.shiftKey && terminal.hasMouseTracking()
  const take = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }

  const down = (event: MouseEvent) => {
    if (!wanted(event)) return
    const cell = cellAt(event)
    if (!cell) return
    take(event)
    pressed = Math.min(event.button, 2)
    last = `${cell.column};${cell.row}`
    report(pressed | modifiers(event), cell)
  }
  const up = (event: MouseEvent) => {
    if (pressed === undefined) return
    const cell = cellAt(event)
    const code = pressed
    pressed = undefined
    if (!cell) return
    take(event)
    report(code | modifiers(event), cell, true)
  }
  const move = (event: MouseEvent) => {
    if (!wanted(event)) return
    const cell = cellAt(event)
    if (!cell) return
    const where = `${cell.column};${cell.row}`
    if (where === last) return
    last = where
    take(event)
    // 32 marks motion; 3 means "no button held".
    report(32 | (pressed ?? 3) | modifiers(event), cell)
  }
  // One browser wheel event is not one terminal scroll step: a mouse notch is three lines and a trackpad sends many
  // small events that add up by distance. The accumulator turns either into whole steps and keeps the remainder.
  const accumulator = createWheelAccumulator()
  // Returns true when the wheel was forwarded to the application, which tells ghostty-web to do nothing more.
  // Without this, ghostty-web also turns each wheel event into up to five arrow-key presses on the alternate
  // screen, so the application scrolls AND its selection moves. It runs for the whole page, so it also covers
  // the margins around the cell grid.
  const wheel = (event: WheelEvent): boolean => {
    if (!wanted(event)) return false
    // Over the margin past the last cell, use the nearest cell: the wheel still belongs to the application.
    const cell = cellAt(event, true)
    if (!cell) return false
    take(event)
    const lines = wheelLines(
      { deltaY: event.deltaY, deltaMode: event.deltaMode, wheelDeltaY: (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY },
      terminal.renderer?.getMetrics().height ?? 0,
      terminal.rows,
    )
    const steps = accumulator.push(lines)
    for (let step = 0; step < Math.abs(steps); step++) report((steps < 0 ? 64 : 65) | modifiers(event), cell)
    return true
  }
  terminal.attachCustomWheelEventHandler?.(wheel)

  // Capture phase on the container runs before ghostty-web's own handlers on the elements inside it.
  host.addEventListener("mousedown", down, { capture: true })
  document.addEventListener("mouseup", up, { capture: true })
  host.addEventListener("mousemove", move, { capture: true })
  return () => {
    host.removeEventListener("mousedown", down, { capture: true })
    document.removeEventListener("mouseup", up, { capture: true })
    host.removeEventListener("mousemove", move, { capture: true })
    terminal.attachCustomWheelEventHandler?.(() => false)
  }
}
