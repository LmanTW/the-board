import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommandQueue } from "../src/queue.ts"

// Two OpenCode servers on one machine share the queue's folder. Pid 1 (on Windows our parent) stands for the other server: it is alive and not us.
const OTHER = process.platform === "win32" ? process.ppid : 1
const dir = () => mkdtempSync(join(tmpdir(), "board-lock-"))
const lockOf = (logDir: string) => join(logDir, "queue.lock")
const job = (over: Record<string, unknown> = {}) => ({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "light" as const, cwd: tmpdir(), sessionID: "ses_x", projectID: "p", ...over })
const savedJob = (id: string) => ({ id, command: "sleep 99", wrapped: "sleep 99", description: "Other job", weight: "light", cwd: "/", sessionID: "ses_y", projectID: "p", state: "queued", queuedAt: Date.now(), startedAt: null, attempts: 0, restored: false, peakMb: 0, timeoutMs: 1000, pid: null, pidStart: null, logFile: "/tmp/x.log", exitFile: "/tmp/x.exit" })

test("the first queue takes the lock and a later one in the same process shares it", () => {
  const logDir = dir()
  const first = new CommandQueue({ logDir })
  const second = new CommandQueue({ logDir })
  try {
    expect(first.standby).toBe(false)
    expect(second.standby).toBe(false)
    expect(JSON.parse(readFileSync(lockOf(logDir), "utf8")).pid).toBe(process.pid)
  } finally {
    first.dispose()
    second.dispose()
  }
})

test("a queue whose lock another live server holds only shows the queue and changes nothing", () => {
  const logDir = dir()
  writeFileSync(lockOf(logDir), JSON.stringify({ pid: OTHER, start: null }))
  const state = JSON.stringify({ boot: "", counter: 7, jobs: [savedJob("q7")], recent: [], undelivered: [] })
  writeFileSync(join(logDir, "state.json"), state)
  const queue = new CommandQueue({ logDir })
  try {
    expect(queue.standby).toBe(true)
    expect(queue.snapshot("p").jobs.map((j) => j.id)).toEqual(["q7"])
    expect(() => queue.runInBackground(job())).toThrow(`another OpenCode server (pid ${OTHER})`)
    expect(() => queue.stop("q7", "p")).toThrow(/another OpenCode server/)
    expect(queue.stopTagged("p", () => true)).toBe(0)
    expect(readFileSync(join(logDir, "state.json"), "utf8")).toBe(state)
    expect(JSON.parse(readFileSync(lockOf(logDir), "utf8")).pid).toBe(OTHER)
  } finally {
    queue.dispose()
  }
})

test("a lock whose server is gone is taken over, and the next job id continues after the saved ones", () => {
  const logDir = dir()
  writeFileSync(lockOf(logDir), JSON.stringify({ pid: 2 ** 22 + 12345, start: "1" }))
  writeFileSync(join(logDir, "state.json"), JSON.stringify({ boot: "", counter: 41, jobs: [], recent: [], undelivered: [] }))
  const queue = new CommandQueue({ logDir })
  try {
    expect(queue.standby).toBe(false)
    expect(queue.runInBackground(job({ weight: "watch" }))).toBe("q42")
    expect(JSON.parse(readFileSync(lockOf(logDir), "utf8")).pid).toBe(process.pid)
  } finally {
    queue.dispose()
  }
})

test("a lock whose pid now belongs to another process is not mistaken for a live server", () => {
  const logDir = dir()
  writeFileSync(lockOf(logDir), JSON.stringify({ pid: OTHER, start: "not-the-start-time" }))
  const queue = new CommandQueue({ logDir })
  try {
    expect(queue.standby).toBe(false)
  } finally {
    queue.dispose()
  }
})

test("a standby queue takes over once the other server's lock is released, and then runs jobs", async () => {
  const logDir = dir()
  writeFileSync(lockOf(logDir), JSON.stringify({ pid: OTHER, start: null }))
  const queue = new CommandQueue({ logDir, batchMs: 50 })
  const sent: string[] = []
  queue.attach("p", async (_session, text) => void sent.push(text))
  try {
    expect(queue.standby).toBe(true)
    rmSync(lockOf(logDir))
    expect(queue.runInBackground(job({ weight: "watch" }))).toBe("q1")
    expect(queue.standby).toBe(false)
    for (const start = Date.now(); sent.length === 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(sent).toHaveLength(1)
    expect(existsSync(join(logDir, "state.json"))).toBe(true)
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a standby queue notices on its own tick that the lock is free and picks up the saved jobs", async () => {
  const logDir = dir()
  writeFileSync(lockOf(logDir), JSON.stringify({ pid: OTHER, start: null }))
  const queue = new CommandQueue({ logDir })
  try {
    expect(queue.snapshot("p").jobs).toHaveLength(0)
    writeFileSync(join(logDir, "state.json"), JSON.stringify({ boot: "", counter: 3, jobs: [{ ...savedJob("q3"), wrapped: "true", command: "true", weight: "watch", logFile: join(logDir, "a-q3.log"), exitFile: join(logDir, "a-q3.exit") }], recent: [], undelivered: [] }))
    rmSync(lockOf(logDir))
    for (const start = Date.now(); !queue.snapshot("p").recent.some((r) => r.id === "q3") && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(queue.standby).toBe(false)
    expect(queue.snapshot("p").recent.map((r) => r.id)).toContain("q3")
  } finally {
    queue.dispose()
  }
}, 30_000)
