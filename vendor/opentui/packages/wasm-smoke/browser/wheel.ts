// Turns browser wheel events into whole terminal scroll steps, the way a desktop terminal does: a notch of a
// mouse wheel is a few lines, a trackpad moves by distance (pixels divided by the cell height), and the part of a
// line that did not make a whole step is carried to the next event instead of being lost or rounded up.

/** Lines one notch of a mouse wheel scrolls. Ghostty and most terminals send three. */
export const LINES_PER_NOTCH = 3

/** A wheel event reduced to the fields that decide its size. */
export interface WheelLike {
  deltaY: number
  /** 0 = pixels, 1 = lines, 2 = pages. */
  deltaMode: number
  /** Legacy field: a multiple of 120 for each notch of a mouse wheel, an arbitrary number for a trackpad. */
  wheelDeltaY?: number
}

/** True for one notch of a mouse wheel, which a trackpad never produces. */
export function isNotch(event: WheelLike) {
  if (event.deltaY === 0) return false
  if (event.wheelDeltaY === undefined || event.wheelDeltaY === 0) return false
  return Math.abs(event.deltaY) >= 50 && event.wheelDeltaY % 120 === 0
}

/** Signed lines for one event: positive scrolls down. */
export function wheelLines(event: WheelLike, cellHeight: number, rows: number) {
  if (event.deltaMode === 1) return event.deltaY
  if (event.deltaMode === 2) return event.deltaY * rows
  if (isNotch(event)) return Math.sign(event.deltaY) * LINES_PER_NOTCH * Math.max(1, Math.round(Math.abs(event.wheelDeltaY!) / 120))
  return cellHeight > 0 ? event.deltaY / cellHeight : Math.sign(event.deltaY)
}

/** Adds each event's lines to a running total and hands back whole steps. */
export function createWheelAccumulator() {
  let remainder = 0
  return {
    /** Whole steps to send now (signed), keeping the fraction for later. A turn around drops the old fraction. */
    push(lines: number, limit = 24) {
      if (remainder * lines < 0) remainder = 0
      remainder += lines
      const steps = Math.trunc(remainder)
      remainder -= steps
      // `+ 0` turns a -0 from truncating a small negative number into a plain 0.
      return Math.max(-limit, Math.min(limit, steps)) + 0
    },
    reset() {
      remainder = 0
    },
  }
}
