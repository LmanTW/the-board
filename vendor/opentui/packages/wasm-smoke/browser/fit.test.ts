import { describe, expect, test } from "bun:test"
import { cellsFor } from "./fit.ts"
import { planCell } from "./pixel-grid.ts"

describe("cellsFor", () => {
  test("fills the box with whole cells and reserves nothing", () => {
    // 1100 / 13 = 84.6 columns, 650 / 15 = 43.3 rows.
    expect(cellsFor(1100, 650, { width: 13, height: 15 })).toEqual({ cols: 84, rows: 43 })
  })

  test("an exact multiple uses every cell", () => {
    expect(cellsFor(1040, 600, { width: 13, height: 15 })).toEqual({ cols: 80, rows: 40 })
  })

  test("never goes below the smallest grid the terminal accepts", () => {
    expect(cellsFor(5, 5, { width: 13, height: 15 })).toEqual({ cols: 2, rows: 1 })
  })

  test("waits for a measured font or a laid-out container", () => {
    expect(cellsFor(1100, 650, { width: 0, height: 15 })).toBeUndefined()
    expect(cellsFor(1100, 650, { width: 13, height: NaN })).toBeUndefined()
    expect(cellsFor(0, 650, { width: 13, height: 15 })).toBeUndefined()
  })
})

test("a container exactly N fractional cells wide holds N columns, at every display scale", () => {
  for (let ratio = 0.8; ratio <= 3.001; ratio += 0.05) {
    const width = planCell(7.8, ratio, 13).width
    for (let cols = 40; cols <= 400; cols++) expect(cellsFor(cols * width, 600, { width, height: 15 })!.cols).toBe(cols)
  }
})
