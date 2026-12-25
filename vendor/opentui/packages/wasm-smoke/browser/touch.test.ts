import { describe, expect, test } from "bun:test"
import { createMomentum, createTouchTracker, fontSizeFor, TAP_SLOP } from "./touch.ts"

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
    expect(fontSizeFor(true)).toBe(16)
    expect(fontSizeFor(true)).toBeGreaterThanOrEqual(fontSizeFor(false) * 1.2)
  })
})

describe("fling", () => {
  /** A finger moving up at `pxPerMs`, one move every 16 ms, then lifted `pauseMs` after the last move. */
  const drag = (pxPerMs: number, pauseMs = 0, moves = 12) => {
    const touch = createTouchTracker()
    touch.begin(100, 600, 0)
    let y = 600
    let at = 0
    for (let i = 0; i < moves; i++) {
      at += 16
      y -= pxPerMs * 16
      touch.move(100, y, CELL, at)
    }
    return { touch, lift: at + pauseMs }
  }

  test("a finger that was moving up at 1 px per ms flings down at 50 lines per second", () => {
    const { touch, lift } = drag(1)
    expect(touch.fling(CELL, lift)).toBeCloseTo(50, 0)
  })

  test("a finger moving down flings up", () => {
    const touch = createTouchTracker()
    touch.begin(100, 100, 0)
    for (let i = 1; i <= 10; i++) touch.move(100, 100 + i * 16, CELL, i * 16)
    expect(touch.fling(CELL, 160)).toBeLessThan(-40)
  })

  test("only the last 100 ms count, so a slow start and a fast end is a fast fling", () => {
    const touch = createTouchTracker()
    touch.begin(100, 600, 0)
    let y = 600
    for (let i = 1; i <= 10; i++) touch.move(100, (y -= 2), CELL, i * 16)
    for (let i = 11; i <= 20; i++) touch.move(100, (y -= 24), CELL, i * 16)
    expect(touch.fling(CELL, 320)).toBeGreaterThan(60)
  })

  test("a finger that rests before it lifts does not fling", () => {
    const { touch, lift } = drag(1, 200)
    expect(touch.fling(CELL, lift)).toBe(0)
  })

  test("a tap, or a touch that never scrolled, does not fling", () => {
    const touch = createTouchTracker()
    touch.begin(100, 100, 0)
    touch.move(102, 103, CELL, 16)
    expect(touch.fling(CELL, 32)).toBe(0)
  })

  test("touches that arrive far apart (a busy page) still give a speed from the last two", () => {
    const touch = createTouchTracker()
    touch.begin(100, 700, 0)
    touch.move(100, 650, CELL, 50)
    touch.move(100, 600, CELL, 100)
    touch.move(100, 550, CELL, 150)
    expect(touch.fling(CELL, 180)).toBeCloseTo(50, 0)
  })

  test("a single move is not enough to know a speed", () => {
    const touch = createTouchTracker()
    touch.begin(100, 600, 0)
    touch.move(100, 300, CELL, 16)
    expect(touch.fling(CELL, 20)).toBe(0)
  })
})

describe("createMomentum", () => {
  const run = (speed: number, frameMs: number) => {
    const momentum = createMomentum()
    momentum.start(speed)
    let lines = 0
    let time = 0
    while (momentum.active && time < 10_000) {
      lines += momentum.step(frameMs)
      time += frameMs
    }
    return { lines, time }
  }

  test("it keeps going after the lift, slows down and stops", () => {
    const momentum = createMomentum()
    momentum.start(60)
    const first = momentum.step(16)
    const later = Array.from({ length: 30 }, () => momentum.step(16))
    expect(first).toBeGreaterThan(0.5)
    expect(later[later.length - 1]).toBeLessThan(first)
    expect(later.every((lines, i) => i === 0 || lines <= later[i - 1] + 1e-9)).toBe(true)
    run(60, 16)
    expect(run(60, 16).time).toBeLessThan(3000)
  })

  test("it ends in the same place whatever the frame rate, a little short of speed times the time constant", () => {
    // It stops when the speed has fallen to 2 lines per second, which leaves 2 * 0.35 lines of the full 60 * 0.35.
    const expected = (60 - 2) * 0.35
    for (const frame of [8, 16, 33, 50]) expect(run(60, frame).lines).toBeCloseTo(expected, 0)
    const ends = [8, 16, 33, 50].map((frame) => run(60, frame).lines)
    expect(Math.max(...ends) - Math.min(...ends)).toBeLessThan(0.5)
  })

  test("a faster fling goes further, a slower one less, and the direction is kept", () => {
    expect(run(100, 16).lines).toBeGreaterThan(run(40, 16).lines)
    expect(run(-60, 16).lines).toBeCloseTo(-run(60, 16).lines, 5)
  })

  test("a speed too small to be a fling does not start, and a huge one is capped", () => {
    const slow = createMomentum()
    slow.start(5)
    expect(slow.active).toBe(false)
    expect(slow.step(16)).toBe(0)
    const huge = createMomentum()
    huge.start(100000)
    expect(huge.speed).toBe(120)
  })

  test("a touch stops it at once", () => {
    const momentum = createMomentum()
    momentum.start(80)
    momentum.step(16)
    momentum.stop()
    expect(momentum.active).toBe(false)
    expect(momentum.step(16)).toBe(0)
  })

  test("a long pause between frames (a background tab) does not jump", () => {
    const momentum = createMomentum()
    momentum.start(60)
    expect(momentum.step(5000)).toBeLessThan(60 * 0.35)
  })
})
