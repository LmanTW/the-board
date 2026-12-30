import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { adviseWeight, describeAdvice, type AdviceInput } from "../src/advice.ts"
import { formatWake } from "../src/format.ts"
import { CommandQueue, type JobResult } from "../src/queue.ts"

// A 16 GB machine: light 2048 MB, heavy 12288 MB.
const budgets = { light: 2048, heavy: 12288 }
const ok = (over: Partial<AdviceInput> = {}): AdviceInput => ({
  weight: "light",
  exitCode: 0,
  timedOut: false,
  cancelled: false,
  overBudget: false,
  outputLimit: false,
  lost: false,
  peakMb: 300,
  budgets,
  ...over,
})

describe("adviseWeight", () => {
  test("a heavy command that used little is advised to be light", () => {
    const advice = adviseWeight(ok({ weight: "heavy", peakMb: 900 }))!
    expect(advice).toMatchObject({ weight: "light", change: "lighter", peakMb: 900, budgetMb: 2048, unmeasured: false })
  })
  test("a light command that stays well inside its budget keeps it", () => {
    expect(adviseWeight(ok({ peakMb: 600 }))).toMatchObject({ weight: "light", change: "keep" })
  })
  test("the headroom is the one the scheduler keeps: peak times 1.5 must fit the budget", () => {
    // 1365 * 1.5 = 2048 fits; 1366 * 1.5 = 2049 does not
    expect(adviseWeight(ok({ peakMb: 1365 }))!.weight).toBe("light")
    expect(adviseWeight(ok({ peakMb: 1366 }))!.weight).toBe("heavy")
  })
  test("a light command that finished near its budget is advised to be heavy", () => {
    expect(adviseWeight(ok({ peakMb: 1900 }))).toMatchObject({ weight: "heavy", change: "heavier", budgetMb: 12288 })
  })
  test("a heavy command stays heavy when it needs the room, and is told when that is close to the most the queue allows", () => {
    expect(adviseWeight(ok({ weight: "heavy", peakMb: 6000 }))).toMatchObject({ weight: "heavy", change: "keep", tight: false })
    expect(adviseWeight(ok({ weight: "heavy", peakMb: 9000 }))).toMatchObject({ weight: "heavy", change: "keep", tight: true })
  })
  test("only a command that succeeded gets advice: it is the only one that showed what a whole run takes", () => {
    for (const over of [{ exitCode: 1 }, { exitCode: null }, { timedOut: true }, { cancelled: true }, { overBudget: true }, { outputLimit: true }, { lost: true }]) {
      expect([over, adviseWeight(ok(over))]).toEqual([over, undefined])
    }
  })
  test("a watcher gets none", () => {
    expect(adviseWeight(ok({ weight: "watch" }))).toBeUndefined()
  })
  test("a command that ended before the first measurement keeps its weight and says it is unmeasured", () => {
    expect(adviseWeight(ok({ peakMb: 0 }))).toMatchObject({ weight: "light", change: "keep", unmeasured: true })
    expect(adviseWeight(ok({ weight: "heavy", peakMb: 0 }))).toMatchObject({ weight: "heavy", change: "keep", unmeasured: true })
  })
  test("the budgets it is given decide the answer, so it follows the RAM", () => {
    const small = { light: 512, heavy: 3072 }
    expect(adviseWeight(ok({ peakMb: 400, budgets: small }))!.weight).toBe("heavy")
    expect(adviseWeight(ok({ peakMb: 400, budgets }))!.weight).toBe("light")
  })
})

describe("describeAdvice", () => {
  test("a lighter weight is explained with the share of the budget it used", () => {
    const lines = describeAdvice(adviseWeight(ok({ weight: "heavy", peakMb: 900 })), "heavy", 12288)
    expect(lines.join("\n")).toContain('weight "light"')
    expect(lines.join("\n")).toContain("900 MB")
    expect(lines.join("\n")).toContain("7%")
  })
  test("a heavier weight says why", () => {
    const text = describeAdvice(adviseWeight(ok({ peakMb: 1900 })), "light", 2048).join("\n")
    expect(text).toContain('weight "heavy"')
    expect(text).toContain("93%")
  })
  test("keeping the weight says so, and nothing for a command with no advice", () => {
    expect(describeAdvice(adviseWeight(ok({ peakMb: 600 })), "light", 2048).join("\n")).toContain('Keep weight "light"')
    expect(describeAdvice(undefined, "light", 2048)).toEqual([])
  })
  test("an unmeasured command says that nothing was measured", () => {
    expect(describeAdvice(adviseWeight(ok({ peakMb: 0 })), "light", 2048).join("\n")).toContain("before the queue measured")
  })
})

describe("in the message to the agent", () => {
  const result = (over: Partial<JobResult> = {}): JobResult => ({
    id: "q1",
    exitCode: 0,
    timedOut: false,
    cancelled: false,
    outputLimit: false,
    overBudget: false,
    weight: "heavy",
    peakMb: 900,
    budgetMb: 12288,
    lost: false,
    restored: false,
    waitedMs: 0,
    ranMs: 5000,
    logFile: "/tmp/x.log",
    tail: "done",
    ...over,
  })
  const job = { id: "q1", description: "Build", command: "make" }

  test("a success carries a section with the weight for next time, between the status and the log", () => {
    const text = formatWake(job, result({ advice: adviseWeight(ok({ weight: "heavy", peakMb: 900 })) }))
    expect(text).toContain("## Weight For Next Time")
    expect(text.indexOf("## Status")).toBeLessThan(text.indexOf("## Weight For Next Time"))
    expect(text.indexOf("## Weight For Next Time")).toBeLessThan(text.indexOf("## Command Output"))
    expect(text).toContain('weight "light"')
  })
  test("a failure or a kill has no such section", () => {
    expect(formatWake(job, result({ exitCode: 1 }))).not.toContain("Weight For Next Time")
    expect(formatWake(job, result({ overBudget: true, advice: undefined }))).not.toContain("Weight For Next Time")
    expect(formatWake(job, result({ overBudget: true }))).toContain("WRONG TIER")
  })
})

describe("in the queue", () => {
  const until = async (done: () => boolean, ms = 20_000) => {
    for (const start = Date.now(); !done(); ) {
      if (Date.now() - start > ms) throw new Error("timed out waiting")
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  test("a command that succeeds is answered with advice from what it used, and one that fails is not", async () => {
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-advice-")), minFreeMb: { light: 0, heavy: 0, watch: 0 }, batchMs: 50 })
    const messages: string[] = []
    queue.attach("p", async (_session, text) => void messages.push(text))
    try {
      // Held for over a second so the once-a-second poll sees it at least once.
      const good = queue.runInBackground({ command: "sleep 1.6; echo fine", wrapped: "sleep 1.6; echo fine", description: "Good", weight: "heavy", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      const bad = queue.runInBackground({ command: "exit 3", wrapped: "exit 3", description: "Bad", weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      await until(() => messages.some((m) => m.includes(good)) && messages.some((m) => m.includes(bad)))
      const goodText = messages.find((m) => m.includes(good))!
      const badText = messages.find((m) => m.includes(bad))!
      expect(goodText).toContain("## Weight For Next Time")
      expect(badText).toContain("FAILED (exit 3)")
      expect(badText).not.toContain("Weight For Next Time")
    } finally {
      queue.dispose()
    }
  }, 30_000)
})
