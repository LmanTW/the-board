import { describe, expect, test } from "bun:test"
import { alignRenderer, keepCanvasSizeExact, planCell, snapMetrics, snapToDevicePixels } from "./pixel-grid.ts"

describe("snapToDevicePixels", () => {
  test("whole ratios keep an integer size as it is", () => {
    for (const ratio of [1, 2, 3, 4]) expect(snapToDevicePixels(15, ratio)).toBe(15)
  })

  test("1.5x needs an even size: 15 becomes 16, 13 becomes 14", () => {
    expect(snapToDevicePixels(15, 1.5)).toBe(16)
    expect(snapToDevicePixels(13, 1.5)).toBe(14)
    expect(snapToDevicePixels(14, 1.5)).toBe(14)
  })

  test("1.25x needs a multiple of 4, 1.75x too", () => {
    expect(snapToDevicePixels(15, 1.25)).toBe(16)
    expect(snapToDevicePixels(13, 1.25)).toBe(16)
    expect(snapToDevicePixels(13, 1.75)).toBe(16)
    expect(snapToDevicePixels(17, 1.75)).toBe(20)
  })

  test("the result is always a whole number of device pixels when there is a nearby one", () => {
    for (const ratio of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]) {
      for (let size = 8; size <= 40; size++) {
        const n = snapToDevicePixels(size, ratio)
        expect(n).toBeGreaterThanOrEqual(size)
        expect(Math.abs(n * ratio - Math.round(n * ratio))).toBeLessThan(1e-6)
        // And it is the smallest such integer.
        for (let smaller = size; smaller < n; smaller++) expect(Math.abs(smaller * ratio - Math.round(smaller * ratio))).toBeGreaterThan(1e-6)
      }
    }
  })

  test("falls back to the next whole CSS pixel for a ratio with no near solution", () => {
    expect(snapToDevicePixels(15, 1.3333333)).toBe(15)
    expect(snapToDevicePixels(15, 0)).toBe(15)
    expect(snapToDevicePixels(15.2, 1)).toBe(16)
  })
})

describe("snapMetrics", () => {
  test("snaps both sides and centres the text in the taller cell", () => {
    expect(snapMetrics({ width: 13, height: 15, baseline: 12 }, 1.5)).toEqual({ width: 14, height: 16, baseline: 12 })
    expect(snapMetrics({ width: 13, height: 15, baseline: 12 }, 1.25)).toEqual({ width: 16, height: 16, baseline: 12 })
    expect(snapMetrics({ width: 13, height: 14, baseline: 12 }, 1.75)).toEqual({ width: 16, height: 16, baseline: 13 })
    expect(snapMetrics({ width: 13, height: 15, baseline: 12 }, 1)).toEqual({ width: 13, height: 15, baseline: 12 })
  })
})

describe("alignRenderer", () => {
  function setup(initialRatio: number) {
    let ratio = initialRatio
    const renderer = {
      devicePixelRatio: 1,
      metrics: { width: 13, height: 15, baseline: 12 },
      measureFont() {
        return { width: 13, height: 15, baseline: 12 }
      },
    }
    let notify = () => {}
    const changes: string[] = []
    let tick = () => {}
    let polling = true
    const grid = alignRenderer(renderer, {
      ratio: () => ratio,
      watch: (listener) => {
        notify = listener
        return () => {}
      },
      every: (fn) => {
        tick = fn
        return () => {
          polling = false
        }
      },
      onChange: () => changes.push(`${renderer.metrics.width}x${renderer.metrics.height}`),
    })
    return {
      renderer,
      grid,
      changes,
      setRatio: (next: number) => ((ratio = next), notify()),
      // The ratio changes with no event at all; only the periodic check can notice.
      setRatioSilently: (next: number) => (ratio = next),
      tick: () => tick(),
      isPolling: () => polling,
    }
  }

  test("adopts the current ratio and snapped cell at once", () => {
    const { renderer } = setup(1.5)
    expect(renderer.devicePixelRatio).toBe(1.5)
    expect(renderer.metrics).toEqual({ width: 14, height: 16, baseline: 12 })
  })

  test("a later ratio change re-measures and tells the page", () => {
    const { renderer, changes, setRatio } = setup(1)
    expect(renderer.metrics).toEqual({ width: 13, height: 15, baseline: 12 })
    setRatio(2)
    expect(renderer.devicePixelRatio).toBe(2)
    expect(renderer.metrics.width).toBe(13)
    expect(changes).toEqual([])
    setRatio(1.5)
    expect(renderer.metrics).toEqual({ width: 14, height: 16, baseline: 12 })
    expect(changes).toEqual(["14x16"])
  })

  test("a change that raises no event is still found by the periodic check", () => {
    const { renderer, changes, setRatioSilently, tick } = setup(1)
    tick()
    expect(changes).toEqual([])
    setRatioSilently(1.5)
    expect(renderer.devicePixelRatio).toBe(1)
    tick()
    expect(renderer.devicePixelRatio).toBe(1.5)
    expect(renderer.metrics).toEqual({ width: 14, height: 16, baseline: 12 })
    expect(changes).toEqual(["14x16"])
    // Several changes in a row, as when the window moves between screens.
    setRatioSilently(2)
    tick()
    expect(renderer.devicePixelRatio).toBe(2)
    setRatioSilently(1.25)
    tick()
    expect(renderer.devicePixelRatio).toBe(1.25)
    expect(renderer.metrics).toEqual({ width: 16, height: 16, baseline: 12 })
  })

  test("the periodic check does nothing while the ratio is unchanged", () => {
    const { changes, tick } = setup(1.5)
    for (let i = 0; i < 5; i++) tick()
    expect(changes).toEqual([])
  })

  test("dispose puts the original measuring back and stops the periodic check", () => {
    const { renderer, grid, isPolling } = setup(1.5)
    expect(isPolling()).toBe(true)
    grid.dispose()
    expect(isPolling()).toBe(false)
    expect(renderer.measureFont()).toEqual({ width: 13, height: 15, baseline: 12 })
  })
})

describe("planCell", () => {
  test("the cell is exactly a whole number of device pixels wide and the font fills it", () => {
    for (const ratio of [0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.75, 1.8, 2, 2.5, 3]) {
      const plan = planCell(7.8, ratio, 13)
      expect(Math.abs(plan.width * ratio - Math.round(plan.width * ratio))).toBeLessThan(1e-9)
      expect(plan.device).toBe(Math.round(7.8 * ratio))
      // the font is scaled so a character is as wide as the cell
      expect((plan.fontSize / 13) * 7.8).toBeCloseTo(plan.width, 9)
    }
  })

  test("the extra space per character is never more than half a device pixel", () => {
    for (let ratio = 0.8; ratio <= 3; ratio += 0.05) {
      const plan = planCell(7.8, ratio, 13)
      expect(Math.abs(plan.width - 7.8) * ratio).toBeLessThanOrEqual(0.5 + 1e-9)
    }
  })

  test("it keeps working for a ratio of 0, a width of 0 or a missing measurement", () => {
    expect(planCell(7.8, 0, 13).width).toBeGreaterThan(0)
    expect(planCell(0, 1, 13)).toEqual({ width: 1, device: 1, fontSize: 13 })
  })
})

describe("exact cell width in the renderer", () => {
  test("measureFont returns the exact width, scales the font, and snaps only the height", () => {
    let fontSize = 13
    const renderer = {
      devicePixelRatio: 1.2,
      metrics: { width: 13, height: 15, baseline: 12 },
      fontSize: 13,
      measureFont(this: { fontSize: number }) {
        fontSize = this.fontSize
        return { width: Math.ceil(this.fontSize * 0.6), height: Math.ceil(this.fontSize * 1.15), baseline: 11 }
      },
    }
    alignRenderer(renderer, { ratio: () => 1.2, watch: () => () => {}, every: () => () => {}, exactWidth: { fontSize: 13, advance: (size) => size * 0.6 } })
    expect(renderer.metrics.width).toBeCloseTo(7.5, 9)
    expect(fontSize).toBeCloseTo(12.5, 9)
    expect(Math.abs(renderer.metrics.height * 1.2 - Math.round(renderer.metrics.height * 1.2))).toBeLessThan(1e-9)
  })
})

describe("keepCanvasSizeExact", () => {
  // A canvas keeps whole pixels only. This stands in for one.
  function fakeCanvas() {
    const proto = {} as Record<string, unknown>
    let w = 0, h = 0
    Object.defineProperty(proto, "width", { get: () => w, set: (v: number) => (w = Math.round(v)), configurable: true })
    Object.defineProperty(proto, "height", { get: () => h, set: (v: number) => (h = Math.round(v)), configurable: true })
    const canvas = Object.create(proto)
    return { canvas, proto }
  }

  test("reads back what was set, so a comparison with the wanted size matches", () => {
    const { canvas, proto } = fakeCanvas()
    keepCanvasSizeExact(canvas, proto)
    canvas.width = 810.0000000000001
    canvas.height = 590.4
    expect(canvas.width).toBe(810.0000000000001)
    expect(canvas.height).toBe(590.4)
  })

  test("a size that changed is reported as it is, not as the old wanted size", () => {
    const { canvas, proto } = fakeCanvas()
    keepCanvasSizeExact(canvas, proto)
    canvas.width = 800.2
    proto.width = 640
    expect(canvas.width).toBe(640)
  })
})
