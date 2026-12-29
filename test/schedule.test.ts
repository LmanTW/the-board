import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommandQueue } from "../src/queue.ts"
import { fits, minReserveMb, pickNext, reserveMb, type SchedEnv, type SchedJob } from "../src/schedule.ts"

const COST = { light: 1, heavy: 3, watch: 0 }
const BUDGET = { light: 2000, heavy: 8000, watch: 2000 }
const FREE = { light: 1000, heavy: 6000, watch: 1000 }

/** A 16 GB machine with the default costs, capacity 5 and the 85% total (13.6 GB). */
const env = (over: Partial<SchedEnv> = {}): SchedEnv => ({
  capacity: 5,
  cost: (w) => COST[w],
  budgetMb: (w) => BUDGET[w],
  minFreeMb: (w) => FREE[w],
  minReserveMb: 512,
  freeMb: 12000,
  totalBudgetMb: 13600,
  now: 1_000_000,
  starveMs: 90_000,
  blockedSince: new Map(),
  ...over,
})
const queued = (id: string, weight: SchedJob["weight"] = "light"): SchedJob => ({ id, weight, state: "queued", startedAt: null, peakMb: 0 })
const running = (id: string, weight: SchedJob["weight"] = "light", over: Partial<SchedJob> = {}): SchedJob => ({ id, weight, state: "running", startedAt: 1_000_000 - 1000, peakMb: 0, ...over })

describe("a light command runs beside a heavy one", () => {
  test("the heavy job runs and a light one starts next to it", () => {
    const jobs = [running("h", "heavy"), queued("l1")]
    expect(pickNext(jobs, env()).start?.id).toBe("l1")
  })
  test("but not so many that the slots or the memory run out", () => {
    // heavy (3) + light (1) + light (1) = 5: the third light has no slot
    const jobs = [running("h", "heavy"), running("a"), running("b"), queued("c")]
    expect(pickNext(jobs, env()).start).toBeUndefined()
  })
  test("two heavy jobs never run together", () => {
    expect(fits(queued("h2", "heavy"), [running("h1", "heavy")], env())).toBe(false)
  })
  test("a job whose budget would take the total over the limit waits, even with a free slot", () => {
    // 8000 + 2000 + 2000 of reserved budgets is 12000, and one more light makes 14000 > 13600
    const three = [running("h", "heavy"), running("a"), running("b")]
    expect(fits(queued("c"), three, env({ capacity: 9 }))).toBe(false)
    expect(fits(queued("c"), three.slice(0, 2), env({ capacity: 9 }))).toBe(true)
  })
  test("a heavy job that has shown it uses little makes room for more", () => {
    const small = running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 1000 })
    expect(reserveMb(small, env())).toBe(1500)
    // 1500 + 2000 + 2000 reserved, and this light's 2000, is 7500 of 8000; with the whole 8000 reserved it would not fit
    expect(fits(queued("l"), [small, running("a"), running("b")], env({ capacity: 9, totalBudgetMb: 8000 }))).toBe(true)
    expect(fits(queued("l"), [{ ...small, peakMb: 0 }, running("a"), running("b")], env({ capacity: 9, totalBudgetMb: 8000 }))).toBe(false)
  })
  test("the floor of a measured job is a share of the RAM", () => {
    expect(minReserveMb(16 * 1024)).toBe(512)
    expect(minReserveMb(64 * 1024)).toBe(2048)
    expect(minReserveMb(4 * 1024)).toBe(128)
    const tiny = running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 10 })
    expect(reserveMb(tiny, env({ minReserveMb: minReserveMb(64 * 1024) }))).toBe(2048)
    expect(reserveMb(tiny, env({ minReserveMb: minReserveMb(4 * 1024) }))).toBe(128)
  })
  test("a young job keeps its whole budget reserved, a measured one never goes under the floor", () => {
    expect(reserveMb(running("h", "heavy"), env())).toBe(8000)
    expect(reserveMb(running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 10 }), env())).toBe(512)
    expect(reserveMb(running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 20000 }), env())).toBe(8000)
  })
})

describe("order and fairness", () => {
  test("the first that fits starts, in queue order", () => {
    expect(pickNext([queued("a"), queued("b")], env()).start?.id).toBe("a")
  })
  test("a heavy job that cannot start yet lets a light one behind it go", () => {
    const jobs = [running("r1"), running("r2"), running("r3"), queued("h", "heavy"), queued("l")]
    const pick = pickNext(jobs, env())
    expect(pick.start?.id).toBe("l")
    expect(pick.blocked?.id).toBe("h")
  })
  test("after it has been first in line for the limit, nothing goes past it", () => {
    const jobs = [running("r1"), running("r2"), running("r3"), queued("h", "heavy"), queued("l")]
    const stuck = new Map([["h", 1_000_000 - 90_000]])
    const pick = pickNext(jobs, env({ blockedSince: stuck }))
    expect(pick.start).toBeUndefined()
    expect(pick.blocked?.id).toBe("h")
  })
  test("starveMs 0 keeps strict order", () => {
    const jobs = [running("r1"), running("r2"), running("r3"), queued("h", "heavy"), queued("l")]
    expect(pickNext(jobs, env({ starveMs: 0 })).start).toBeUndefined()
  })
  test("once the heavy job fits it starts first, even with lights behind it", () => {
    const jobs = [queued("h", "heavy"), queued("l")]
    expect(pickNext(jobs, env()).start?.id).toBe("h")
  })
  test("a job alone always runs, whatever the total says", () => {
    expect(fits(queued("h", "heavy"), [], env({ totalBudgetMb: 1000 }))).toBe(true)
  })
  test("not enough free memory stops a job; a light one may still fit where a heavy one does not", () => {
    expect(fits(queued("h", "heavy"), [], env({ freeMb: 3000 }))).toBe(false)
    expect(fits(queued("l"), [], env({ freeMb: 3000 }))).toBe(true)
    expect(fits(queued("l"), [], env({ freeMb: 500 }))).toBe(false)
  })
})

describe("with the default heavy budget", () => {
  const GB = 1024
  // 16 GB machine: heavy budget 75% = 12288, light 12.5% = 2048, total 85% = 13926
  const big = env({ budgetMb: (w) => ({ light: 2048, heavy: 12 * GB, watch: 2048 })[w], totalBudgetMb: 13926 })
  test("a light command waits while a young heavy one still holds its whole budget", () => {
    expect(fits(queued("l"), [running("h", "heavy")], big)).toBe(false)
  })
  test("and runs beside it once the heavy one has shown what it uses", () => {
    const measured = running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 3 * GB })
    expect(fits(queued("l"), [measured], big)).toBe(true)
    const hungry = running("h", "heavy", { startedAt: 1_000_000 - 60_000, peakMb: 11 * GB })
    expect(fits(queued("l"), [hungry], big)).toBe(false)
  })
})

describe("watchers", () => {
  test("go first, take no slot and wait behind nothing", () => {
    const full = [running("h", "heavy"), running("a"), running("b"), queued("c"), queued("w", "watch")]
    expect(pickNext(full, env()).start?.id).toBe("w")
  })
  test("do not count against the slots of the others", () => {
    expect(fits(queued("l"), [running("h", "heavy"), running("w1", "watch"), running("w2", "watch"), running("a")], env())).toBe(true)
  })
})

describe("in the real queue", () => {
  const until = async (done: () => boolean, ms = 20_000) => {
    for (const start = Date.now(); !done(); ) {
      if (Date.now() - start > ms) throw new Error("timed out waiting")
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  const job = (weight: "light" | "heavy", command: string, description: string) => ({ command, wrapped: command, description, weight, cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })

  test("a light command starts and finishes while a heavy one is still running", async () => {
    // No free-memory requirement and the whole RAM as the total, so the test does not depend on the machine it runs on.
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-sched-")), minFreeMb: { light: 0, heavy: 0, watch: 0 }, totalBudgetPercent: 100, batchMs: 100 })
    const messages: string[] = []
    queue.attach("p", async (_session, text) => void messages.push(text))
    try {
      const heavy = queue.runInBackground(job("heavy", "sleep 30", "Heavy"))
      const light = queue.runInBackground(job("light", "echo beside", "Light"))
      const states = () => queue.snapshot("p").jobs.map((j) => `${j.id}:${j.state}`)
      expect(states()).toEqual([`${heavy}:running`, `${light}:running`])
      await until(() => messages.some((m) => m.includes("beside")))
      expect(queue.snapshot("p").jobs.map((j) => j.id)).toEqual([heavy])
      queue.stop(heavy, "p")
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("two heavy commands still take turns", async () => {
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-sched-")), minFreeMb: { light: 0, heavy: 0, watch: 0 } })
    try {
      const first = queue.runInBackground(job("heavy", "sleep 30", "First"))
      const second = queue.runInBackground(job("heavy", "sleep 30", "Second"))
      expect(queue.snapshot("p").jobs.map((j) => `${j.id}:${j.state}`)).toEqual([`${first}:running`, `${second}:queued`])
      queue.stop(second, "p")
      queue.stop(first, "p")
    } finally {
      queue.dispose()
    }
  }, 30_000)
})
