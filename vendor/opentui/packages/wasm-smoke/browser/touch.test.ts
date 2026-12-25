import { describe, expect, test } from "bun:test"
import { createTouchTracker, fontSizeFor, TAP_SLOP } from "./touch.ts"

const CELL = 20

describe("createTouchTracker", () => {
  test("a touch that stays put is a tap at its start", () => {
    const touch = createTouchTracker()
    touch.begin(100, 200)
    expect(touch.move(103, 204, CELL)).toBe(0)
    expect(touch.scrolling).toBe(false)
    expect(touch.end()).toEqual({ x: 100, y: 200 })
    expect(touch.active).toBe(false)
  })

  test("a finger moving up scrolls down, a line for every cell height, and is no tap", () => {
    const touch = createTouchTracker()
    touch.begin(100, 400)
    expect(touch.move(100, 380, CELL)).toBe(1)
    expect(touch.move(100, 320, CELL)).toBe(3)
    expect(touch.scrolling).toBe(true)
    expect(touch.end()).toBeUndefined()
  })

  test("a finger moving down scrolls up", () => {
    const touch = createTouchTracker()
    touch.begin(100, 100)
    expect(touch.move(100, 160, CELL)).toBe(-3)
  })

  test("the part of a line that is not a whole step is carried to the next move", () => {
    const touch = createTouchTracker()
    touch.begin(0, 100)
    expect(touch.move(0, 88, CELL)).toBe(0)
    expect(touch.move(0, 76, CELL)).toBe(1)
    expect(touch.move(0, 56, CELL)).toBe(1)
  })

  test("a wobble inside the tap area scrolls nothing, and a drag past it counts from where the finger was", () => {
    const touch = createTouchTracker()
    touch.begin(50, 300)
    expect(touch.move(50 + TAP_SLOP - 1, 300, CELL)).toBe(0)
    expect(touch.scrolling).toBe(false)
    expect(touch.move(50, 300 - TAP_SLOP - 2 * CELL, CELL)).toBeGreaterThanOrEqual(2)
    expect(touch.scrolling).toBe(true)
  })

  test("a cancelled or unknown touch does nothing", () => {
    const touch = createTouchTracker()
    expect(touch.move(1, 1, CELL)).toBe(0)
    expect(touch.end()).toBeUndefined()
    touch.begin(1, 1)
    touch.cancel()
    expect(touch.active).toBe(false)
    expect(touch.end()).toBeUndefined()
  })

  test("a new touch starts clean after a scroll", () => {
    const touch = createTouchTracker()
    touch.begin(0, 300)
    touch.move(0, 100, CELL)
    touch.end()
    touch.begin(10, 10)
    expect(touch.scrolling).toBe(false)
    expect(touch.end()).toEqual({ x: 10, y: 10 })
  })
})

describe("fontSizeFor", () => {
  test("a touch screen gets clearly larger text than a desktop", () => {
    expect(fontSizeFor(false)).toBe(13)
    expect(fontSizeFor(true)).toBeGreaterThanOrEqual(fontSizeFor(false) * 1.4)
  })
})
