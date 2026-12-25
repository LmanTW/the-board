import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createJail, jailBase, parseEvents, readJail, removeJail, sweepJails } from "../src/cgroup.ts"
import { CommandQueue } from "../src/queue.ts"

// A folder that looks like a cgroup v2 root to the code: the files the kernel would make are plain files here.
const fakeRoot = (controllers = "cpu memory pids") => {
  const root = mkdtempSync(join(tmpdir(), "board-cgroup-"))
  writeFileSync(join(root, "cgroup.controllers"), controllers)
  writeFileSync(join(root, "cgroup.subtree_control"), "cpu memory")
  return root
}

describe("parseEvents", () => {
  test("reads the counters of memory.events", () => {
    expect(parseEvents("low 0\nhigh 0\nmax 35\noom 1\noom_kill 2\noom_group_kill 1\n")).toMatchObject({ max: 35, oom: 1, oom_kill: 2 })
    expect(parseEvents("")).toEqual({})
    expect(parseEvents("junk\nx y\n")).toEqual({})
  })
})

describe("jails in a fake cgroup root", () => {
  test("a jail gets the limit in bytes, no swap, and the whole group dies together", () => {
    const root = fakeRoot()
    const dir = createJail("q7", { limitMb: 300, root }, 1000)!
    expect(dir).toBe(join(root, "the-board-queue", "q7"))
    expect(readFileSync(join(dir, "memory.max"), "utf8")).toBe(String(300 * 1024 * 1024))
    expect(readFileSync(join(dir, "memory.swap.max"), "utf8")).toBe("0")
    expect(readFileSync(join(dir, "memory.oom.group"), "utf8")).toBe("1")
    expect(readFileSync(join(root, "the-board-queue", "memory.max"), "utf8")).toBe(String(1000 * 1024 * 1024))
  })

  test("the combined cap is written even when a sweep found the folder first", () => {
    const root = fakeRoot()
    expect(sweepJails(new Set(), [root])).toBe(0)
    createJail("q1", { limitMb: 10, root }, 500)
    expect(readFileSync(join(root, "the-board-queue", "memory.max"), "utf8")).toBe(String(500 * 1024 * 1024))
  })

  test("a host without the memory controller gets no jail", () => {
    const root = fakeRoot("cpu pids")
    expect(jailBase(undefined, [root])).toBeUndefined()
    expect(createJail("q1", { limitMb: 10, root })).toBeUndefined()
  })

  test("a folder that is not a cgroup at all gets no jail", () => {
    expect(createJail("q1", { limitMb: 10, root: join(tmpdir(), "does-not-exist-" + Date.now()) })).toBeUndefined()
  })

  test("readJail counts the kernel's kills and reads the peak", () => {
    const root = fakeRoot()
    const dir = createJail("q2", { limitMb: 10, root })!
    expect(readJail(dir)).toEqual({ kills: 0, peakMb: 0 })
    writeFileSync(join(dir, "memory.events"), "max 3\noom 1\noom_kill 2\n")
    writeFileSync(join(dir, "memory.peak"), String(64 * 1024 * 1024))
    expect(readJail(dir)).toEqual({ kills: 2, peakMb: 64 })
    expect(readJail(undefined)).toEqual({ kills: 0, peakMb: 0 })
  })

  test("removeJail removes an empty folder and says no to nothing", () => {
    const root = fakeRoot()
    const empty = join(root, "empty")
    require("node:fs").mkdirSync(empty)
    expect(removeJail(empty)).toBe(true)
    expect(existsSync(empty)).toBe(false)
    expect(removeJail(undefined)).toBe(false)
  })

  test("a sweep leaves the jails still in use alone", () => {
    const root = fakeRoot()
    const keep = createJail("q1", { limitMb: 10, root })!
    sweepJails(new Set([keep]), [root])
    expect(existsSync(keep)).toBe(true)
  })
})

// The real thing, where this host lets the test write to cgroups. Elsewhere there is nothing to test, and the queue falls back to polling.
const real = jailBase() !== undefined
const realTest = real ? test : test.skip

describe("a job in a real jail", () => {
  const run = async (options: Record<string, unknown>, command: string) => {
    const logDir = mkdtempSync(join(tmpdir(), "board-jail-"))
    const queue = new CommandQueue({ logDir, batchMs: 50, ...options })
    const got: string[] = []
    queue.attach("p", async (_session, text) => void got.push(text))
    try {
      const id = queue.runInBackground({ command, wrapped: command, description: "Jail test", weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      for (const start = Date.now(); got.length === 0 && Date.now() - start < 40_000; ) await new Promise((r) => setTimeout(r, 100))
      return { id, text: got[0] ?? "", recent: queue.snapshot("p").recent[0] }
    } finally {
      queue.dispose()
    }
  }
  const alloc = (mb: number) => `${JSON.stringify(process.execPath)} -e 'const a = []; for (let i = 0; i < ${Math.ceil(mb / 10)}; i++) a.push(Buffer.alloc(10_000_000, 1)); console.log("survived")'`

  realTest("a program that allocates past its budget is killed by the kernel, and the job says so", async () => {
    const { text, recent } = await run({ budgetMb: { light: 120 }, hardLimitFactor: 1 }, alloc(900))
    // The message quotes the command, which prints "survived": only what the job printed counts.
    expect(text.split("## Command Output")[1]).not.toContain("survived")
    expect(text).toContain("KILLED (over memory budget)")
    expect(text).toContain("hard limit of 120 MB")
    expect(recent.overBudget).toBe(true)
    expect(recent.peakMb).toBeGreaterThanOrEqual(120)
  }, 60_000)

  realTest("a job within its budget runs as before, and its jail is gone afterwards", async () => {
    const { text, id } = await run({ budgetMb: { light: 600 } }, alloc(60))
    expect(text).toContain("OK after")
    expect(text.split("## Command Output")[1]).toContain("survived")
    const base = jailBase()!
    expect(existsSync(join(base, id))).toBe(false)
  }, 60_000)

  realTest("with the hard limit off the job is not jailed", async () => {
    const { text } = await run({ hardLimit: false, budgetMb: { light: 600 } }, `cat /proc/self/cgroup`)
    expect(text).toContain("OK after")
    // Without a jail of its own the job stays where the test runs, which may itself be a queue job's jail.
    const own = readFileSync("/proc/self/cgroup", "utf8").trim()
    expect(text.split("## Command Output")[1]).toContain(own)
  }, 60_000)

  realTest("the job's processes run in the jail while it runs", async () => {
    const { text } = await run({ budgetMb: { light: 600 } }, `cat /proc/self/cgroup; cat /proc/self/oom_score_adj`)
    expect(text).toMatch(/the-board-queue\/q\d+/)
    expect(text).toContain("800")
  }, 60_000)
})
