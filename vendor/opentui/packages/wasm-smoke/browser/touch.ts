// Turns one finger on the terminal into what a terminal application understands: a drag is scrolling, a short touch is a click.
// ghostty-web ignores touch (it cancels the mouse events a tap would make), so without this a phone can neither tap nor scroll.

import { createWheelAccumulator } from "./wheel.ts"

/** How far a finger may wander, in CSS pixels, and still be a tap. */
export const TAP_SLOP = 10

export function createTouchTracker(slop = TAP_SLOP) {
  const accumulator = createWheelAccumulator()
  let start: { x: number; y: number } | undefined
  let last = 0
  let moved = false
  return {
    begin(x: number, y: number) {
      start = { x, y }
      last = y
      moved = false
      accumulator.reset()
    },
    /**
     * Whole scroll steps for this move: positive scrolls down, which is a finger moving up, as on a phone. Nothing
     * until the finger has left the tap area, so a tap that wobbles a little stays a tap.
     */
    move(x: number, y: number, cellHeight: number) {
      if (!start) return 0
      if (!moved && Math.hypot(x - start.x, y - start.y) <= slop) return 0
      moved = true
      const lines = cellHeight > 0 ? (last - y) / cellHeight : 0
      last = y
      return accumulator.push(lines)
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
export const fontSizeFor = (touch: boolean) => (touch ? 19 : 13)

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
