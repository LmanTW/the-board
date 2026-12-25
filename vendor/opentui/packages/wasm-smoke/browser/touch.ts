// Turns one finger on the terminal into what a terminal application understands: a drag is scrolling, a short touch is a click.
// ghostty-web ignores touch (it cancels the mouse events a tap would make), so without this a phone can neither tap nor scroll.

import { createWheelAccumulator } from "./wheel.ts"

/** How far a finger may wander, in CSS pixels, and still be a tap. */
export const TAP_SLOP = 10

/** How far back the finger's speed is measured, and how long a pause before lifting means it was not moving. */
const VELOCITY_WINDOW_MS = 100
const STILL_MS = 80
/** Two points closer in time than this are one stroke of a finger, not a speed. */
const MIN_SPAN_MS = 20

export function createTouchTracker(slop = TAP_SLOP) {
  const accumulator = createWheelAccumulator()
  let start: { x: number; y: number } | undefined
  let last = 0
  let moved = false
  let samples: { t: number; y: number }[] = []
  return {
    begin(x: number, y: number, now = 0) {
      start = { x, y }
      last = y
      moved = false
      samples = [{ t: now, y }]
      accumulator.reset()
    },
    /**
     * Whole scroll steps for this move: positive scrolls down, which is a finger moving up, as on a phone. Nothing
     * until the finger has left the tap area, so a tap that wobbles a little stays a tap.
     */
    move(x: number, y: number, cellHeight: number, now = 0) {
      if (!start) return 0
      samples.push({ t: now, y })
      // The last 100 ms, but never fewer than the last two: a page that is busy delivers touches far apart, and two are enough for a speed.
      samples = samples.filter((sample, index) => now - sample.t <= VELOCITY_WINDOW_MS || index >= samples.length - 2)
      if (!moved && Math.hypot(x - start.x, y - start.y) <= slop) return 0
      moved = true
      const lines = cellHeight > 0 ? (last - y) / cellHeight : 0
      last = y
      return accumulator.push(lines)
    },
    /**
     * How fast the finger was moving when it lifted, in lines per second (positive scrolls down), measured over the last
     * 100 ms. 0 when it was not scrolling, or had stopped before it lifted: a finger that rests and then lifts does not fling.
     */
    fling(cellHeight: number, now = 0) {
      if (!moved || cellHeight <= 0) return 0
      if (samples.length < 2) return 0
      const first = samples[0]
      const lastSample = samples[samples.length - 1]
      if (now - lastSample.t > STILL_MS) return 0
      if (lastSample.t - first.t < MIN_SPAN_MS) return 0
      const seconds = (lastSample.t - first.t) / 1000
      return seconds > 0 ? (first.y - lastSample.y) / cellHeight / seconds : 0
    },
    /** The place of the tap when the finger lifted without having scrolled, else undefined. */
    end() {
      const tap = start && !moved ? start : undefined
      start = undefined
      return tap
    },
    cancel() {
      start = undefined
    },
    get scrolling() {
      return moved
    },
    get active() {
      return start !== undefined
    },
  }
}

/** A phone or tablet: its main pointer is a finger. */
export const isTouchDevice = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches

/**
 * Text size in CSS pixels. A finger needs more room than a mouse, and a phone's screen is read at arm's length, so touch
 * screens get a larger one. The grid then has about as many columns as a narrow terminal, which the board is laid out for.
 */
export const fontSizeFor = (touch: boolean) => (touch ? 16 : 13)

/**
 * Keeps the on-screen keyboard down. ghostty-web focuses a hidden text field on every touch, and a text field with the
 * default input mode raises the keyboard. `inputmode="none"` keeps the field focused, so a hardware keyboard still types,
 * and shows no keyboard. The field is found in the page, not taken from the terminal object, and the attribute is set again
 * on every focus and whenever a field is added, so a field that is made later or made again is covered too.
 */
export function keepKeyboardDown(root: ParentNode = document) {
  const apply = () => root.querySelectorAll("textarea, input").forEach((field) => field.getAttribute("inputmode") !== "none" && field.setAttribute("inputmode", "none"))
  apply()
  root.addEventListener("focusin", apply, { capture: true })
  const observer = new MutationObserver(apply)
  observer.observe(root as Node, { childList: true, subtree: true })
  return () => {
    root.removeEventListener("focusin", apply, { capture: true })
    observer.disconnect()
  }
}

/**
 * The scroll that goes on after the finger lifts: it starts at the speed the finger had and slows down smoothly until it
 * stops, as on a phone. The speed falls by the same share in every instant (exponentially), so the distance it covers does
 * not depend on how often it is advanced: a 30 Hz screen and a 120 Hz one end at the same place.
 */
export function createMomentum(options: { tauMs?: number; stopBelow?: number; maxSpeed?: number } = {}) {
  const tau = (options.tauMs ?? 350) / 1000
  const stopBelow = options.stopBelow ?? 2
  const maxSpeed = options.maxSpeed ?? 120
  let speed = 0
  return {
    /** Starts at `linesPerSecond` (signed). A speed too small to be a fling does not start it. */
    start(linesPerSecond: number) {
      speed = Math.abs(linesPerSecond) < stopBelow * 4 ? 0 : Math.sign(linesPerSecond) * Math.min(Math.abs(linesPerSecond), maxSpeed)
    },
    /** Advances by `dtMs` and returns the lines to scroll in that time (a fraction; the caller keeps the rest). */
    step(dtMs: number) {
      if (speed === 0 || !(dtMs > 0)) return 0
      const dt = Math.min(dtMs, 100) / 1000
      const decay = Math.exp(-dt / tau)
      const lines = speed * tau * (1 - decay)
      speed *= decay
      if (Math.abs(speed) < stopBelow) speed = 0
      return lines
    },
    stop() {
      speed = 0
    },
    get active() {
      return speed !== 0
    },
    get speed() {
      return speed
    },
  }
}
