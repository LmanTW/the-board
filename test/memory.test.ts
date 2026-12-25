import { describe, expect, test } from "bun:test"
import { DEFAULTS, memoryLimit } from "../src/queue.ts"
import { totalMemoryMb } from "../src/proc.ts"

const GB = 1024

describe("memoryLimit", () => {
  test("the defaults are the old limits on a 16 GB machine", () => {
    expect(memoryLimit(DEFAULTS, "minFree", "light", 16 * GB)).toBe(1024)
    expect(memoryLimit(DEFAULTS, "minFree", "heavy", 16 * GB)).toBe(6144)
    expect(memoryLimit(DEFAULTS, "budget", "light", 16 * GB)).toBe(2048)
    expect(memoryLimit(DEFAULTS, "budget", "heavy", 16 * GB)).toBe(8192)
  })

  test("the limits follow the machine's RAM", () => {
    expect(memoryLimit(DEFAULTS, "budget", "heavy", 64 * GB)).toBe(32 * GB)
    expect(memoryLimit(DEFAULTS, "budget", "heavy", 4 * GB)).toBe(2 * GB)
    expect(memoryLimit(DEFAULTS, "minFree", "heavy", 8 * GB)).toBe(3 * GB)
  })

  test("a percentage option replaces the default for its weight only", () => {
    const options = { ...DEFAULTS, budgetPercent: { ...DEFAULTS.budgetPercent, heavy: 25 } }
    expect(memoryLimit(options, "budget", "heavy", 32 * GB)).toBe(8 * GB)
    expect(memoryLimit(options, "budget", "light", 32 * GB)).toBe(4 * GB)
  })

  test("an absolute option in MB wins over the percentage, whatever the RAM", () => {
    const options = { ...DEFAULTS, minFreeMb: { heavy: 4096 }, budgetMb: { light: 512 } }
    expect(memoryLimit(options, "minFree", "heavy", 64 * GB)).toBe(4096)
    expect(memoryLimit(options, "budget", "light", 2 * GB)).toBe(512)
    expect(memoryLimit(options, "minFree", "light", 64 * GB)).toBe(4 * GB)
  })

  test("the defaults have no absolute limit, so they follow the RAM", () => {
    expect(DEFAULTS.minFreeMb).toEqual({})
    expect(DEFAULTS.budgetMb).toEqual({})
  })
})

test("the machine's RAM is read from /proc/meminfo", () => {
  const total = totalMemoryMb()
  expect(total === undefined || total > 0).toBe(true)
  if (total !== undefined) expect(memoryLimit(DEFAULTS, "budget", "heavy")).toBe(Math.round(total / 2))
})
