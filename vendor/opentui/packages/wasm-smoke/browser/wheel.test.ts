import { describe, expect, test } from "bun:test"
import { createWheelAccumulator, isNotch, LINES_PER_NOTCH, wheelLines } from "./wheel.ts"

const CELL = 15
const ROWS = 40

describe("wheelLines", () => {
  test("one notch of a mouse wheel is three lines, in either direction", () => {
    expect(wheelLines({ deltaY: 100, deltaMode: 0, wheelDeltaY: -120 }, CELL, ROWS)).toBe(LINES_PER_NOTCH)
    expect(wheelLines({ deltaY: -100, deltaMode: 0, wheelDeltaY: 120 }, CELL, ROWS)).toBe(-LINES_PER_NOTCH)
  })

  test("a fast flick that the browser reports as several notches scrolls several notches", () => {
    expect(wheelLines({ deltaY: 200, deltaMode: 0, wheelDeltaY: -240 }, CELL, ROWS)).toBe(2 * LINES_PER_NOTCH)
  })

  test("a trackpad moves by distance: pixels divided by the cell height", () => {
    expect(wheelLines({ deltaY: 4, deltaMode: 0, wheelDeltaY: -12 }, CELL, ROWS)).toBeCloseTo(4 / 15)
    expect(wheelLines({ deltaY: 30, deltaMode: 0, wheelDeltaY: -90 }, CELL, ROWS)).toBeCloseTo(2)
    expect(wheelLines({ deltaY: -15, deltaMode: 0 }, CELL, ROWS)).toBeCloseTo(-1)
  })

  test("a large trackpad delta that is not a multiple of 120 is not mistaken for a notch", () => {
    expect(isNotch({ deltaY: 90, deltaMode: 0, wheelDeltaY: -270 })).toBe(false)
    expect(wheelLines({ deltaY: 90, deltaMode: 0, wheelDeltaY: -270 }, CELL, ROWS)).toBeCloseTo(6)
  })

  test("line and page modes use the browser's own units", () => {
    // Firefox reports a mouse notch as 3 lines.
    expect(wheelLines({ deltaY: 3, deltaMode: 1 }, CELL, ROWS)).toBe(3)
    expect(wheelLines({ deltaY: 1, deltaMode: 2 }, CELL, ROWS)).toBe(ROWS)
  })

  test("an unknown cell height still moves one line a step instead of dividing by zero", () => {
    expect(wheelLines({ deltaY: 40, deltaMode: 0 }, 0, ROWS)).toBe(1)
  })
})

describe("createWheelAccumulator", () => {
  test("30 small trackpad events add up to the distance moved, no more", () => {
    const wheel = createWheelAccumulator()
    let total = 0
    for (let i = 0; i < 30; i++) total += wheel.push(wheelLines({ deltaY: 4, deltaMode: 0, wheelDeltaY: -12 }, CELL, ROWS))
    // 120 px / 15 px per line = 8 lines.
    expect(total).toBe(8)
  })

  test("a fraction is carried over, not rounded up on every event", () => {
    const wheel = createWheelAccumulator()
    expect(wheel.push(0.4)).toBe(0)
    expect(wheel.push(0.4)).toBe(0)
    expect(wheel.push(0.4)).toBe(1)
    expect(wheel.push(0.4)).toBe(0)
  })

  test("turning around drops the old fraction", () => {
    const wheel = createWheelAccumulator()
    wheel.push(0.9)
    expect(wheel.push(-0.2)).toBe(0)
    expect(wheel.push(-0.7)).toBe(0)
    expect(wheel.push(-0.4)).toBe(-1)
  })

  test("one event never sends more than the limit", () => {
    const wheel = createWheelAccumulator()
    expect(wheel.push(500, 24)).toBe(24)
    expect(wheel.push(-500, 24)).toBe(-24)
  })

  test("an exact line is sent at once", () => {
    const wheel = createWheelAccumulator()
    expect(wheel.push(3)).toBe(3)
    expect(wheel.push(-3)).toBe(-3)
  })
})
