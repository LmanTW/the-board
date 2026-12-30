import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The server loads the plugin once per project, and each load may evaluate the queue module again (a new copy of the
// class). All of them have to end up sharing one queue, or only the last project to load is told about its results.
test("every project's plugin instance keeps its wake-up hook when the module is evaluated again", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const load = async (n: number) => (await import(`../src/queue.ts?load=${n}`)) as typeof import("../src/queue.js")
  const modules = await Promise.all([1, 2, 3, 4].map(load))
  expect(new Set(modules.map((m) => m.CommandQueue)).size).toBe(4)
  expect(new Set(modules.map((m) => m.SOURCE_ID)).size).toBe(1)

  const received: Record<string, string[]> = {}
  const queues = modules.map((m, i) => {
    const queue = m.queueSingleton({ logDir, batchMs: 100 })
    const project = `project-${i + 1}`
    queue.attach(project, async (_session, text) => void (received[project] = [...(received[project] ?? []), text]))
    return { queue, project }
  })
  try {
    expect(new Set(queues.map((q) => q.queue)).size).toBe(1)
    for (const { queue, project } of queues)
      queue.runInBackground({ command: "echo hi", wrapped: "echo hi", description: `Say hi in ${project}`, weight: "watch", cwd: tmpdir(), sessionID: `ses_${project}`, projectID: project })
    for (const start = Date.now(); Object.keys(received).length < 4 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(Object.keys(received).toSorted()).toEqual(["project-1", "project-2", "project-3", "project-4"])
    for (const texts of Object.values(received)) expect(texts).toHaveLength(1)
  } finally {
    queues[0].queue.dispose()
  }
}, 30_000)

test("a queue that replaces another takes over its wake-up hooks and listeners", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { CommandQueue } = await import("../src/queue.ts")
  const old = new CommandQueue({ logDir, batchMs: 100 })
  const sent: string[] = []
  old.attach("p", async (_session, text) => void sent.push(text))
  let notified = 0
  old.listeners.add(() => void notified++)
  const next = new CommandQueue({ logDir, batchMs: 100 })
  next.adopt(old)
  old.dispose()
  try {
    next.runInBackground({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
    for (const start = Date.now(); sent.length === 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(sent).toHaveLength(1)
    expect(notified).toBeGreaterThan(0)
  } finally {
    next.dispose()
  }
}, 30_000)

test("a message for a project that has no plugin instance for over a day is dropped, a recent one is kept", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { writeFileSync } = await import("node:fs")
  const day = 24 * 60 * 60 * 1000
  const item = (id: string, ago: number, project = "gone") => ({ id, projectID: project, sessionID: "ses_x", text: id, at: Date.now() - ago })
  writeFileSync(
    join(logDir, "state.json"),
    JSON.stringify({ boot: "", counter: 0, jobs: [], recent: [{ id: "q9", description: "Old", weight: "light", exitCode: 0, timedOut: false, cancelled: false, ranMs: 1, logFile: "x", finishedAt: Date.now() - 2 * day, peakMb: 0, overBudget: false }], undelivered: [item("old", 2 * day), item("new", 1000), { id: "q9", projectID: "gone", sessionID: "ses_x", text: "legacy without a time" }] }),
  )
  const { CommandQueue } = await import("../src/queue.ts")
  const queue = new CommandQueue({ logDir, batchMs: 50 })
  try {
    queue.retry()
    const left = JSON.parse((await import("node:fs")).readFileSync(join(logDir, "state.json"), "utf8")).undelivered.map((u: { id: string }) => u.id)
    expect(left).toEqual(["new"])
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a PR watch job of the old design stops without telling the agent anything", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { CommandQueue } = await import("../src/queue.ts")
  const queue = new CommandQueue({ logDir, batchMs: 100 })
  const sent: string[] = []
  queue.attach("p", async (_session, text) => void sent.push(text))
  try {
    queue.runInBackground({ tag: { kind: "pr-watch", url: "https://github.com/o/r/pull/1", watch: "ci" }, command: "sleep 30", wrapped: "sleep 30", description: "Old watcher", weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
    expect(queue.stopTagged("p", (tag) => tag.kind === "pr-watch")).toBe(1)
    for (const start = Date.now(); queue.snapshot("p").jobs.length > 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 600))
    expect(queue.snapshot("p").jobs).toHaveLength(0)
    expect(sent).toEqual([])
  } finally {
    queue.dispose()
  }
}, 30_000)

// A project's main folder and each of its worktrees are separate locations, so one project can have several plugin instances
// at once. Evicting one (OpenCode does it after an hour idle) must not take the others' wake-up hook with it: for a whole
// afternoon every result of a project was left waiting because the worktree that loaded last was the one that went away.
test("a project keeps its wake-up hook when another instance of the same project goes away", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { CommandQueue } = await import("../src/queue.ts")
  const queue = new CommandQueue({ logDir, batchMs: 100 })
  const main: string[] = []
  const worktree: string[] = []
  queue.attach("p", async (_session, text) => void main.push(text))
  const detachWorktree = queue.attach("p", async (_session, text) => void worktree.push(text))
  const run = (n: number) => queue.runInBackground({ command: "echo hi", wrapped: "echo hi", description: `Say hi ${n}`, weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
  const wait = async (done: () => boolean) => {
    for (const start = Date.now(); !done() && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
  }
  try {
    // the newest instance is the one that is used
    run(1)
    await wait(() => worktree.length === 1)
    expect([main.length, worktree.length]).toEqual([0, 1])
    // it goes away: the project's other instance takes over, and nothing is left waiting
    detachWorktree()
    run(2)
    await wait(() => main.length === 1)
    expect([main.length, worktree.length]).toEqual([1, 1])
    expect(main[0]).toContain("Say hi 2")
  } finally {
    queue.dispose()
  }
}, 30_000)

test("with no instance left a result waits, and goes out when one comes back", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { CommandQueue } = await import("../src/queue.ts")
  const queue = new CommandQueue({ logDir, batchMs: 100 })
  const sent: string[] = []
  const detach = queue.attach("p", async (_session, text) => void sent.push(text))
  detach()
  try {
    queue.runInBackground({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
    await new Promise((r) => setTimeout(r, 2500))
    expect(sent).toEqual([])
    queue.attach("p", async (_session, text) => void sent.push(text))
    for (const start = Date.now(); sent.length === 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(sent).toHaveLength(1)
  } finally {
    queue.dispose()
  }
}, 30_000)

test("a queue replacing one of an older version, with one hook per project, keeps that hook", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "board-queue-"))
  const { CommandQueue } = await import("../src/queue.ts")
  const old = new CommandQueue({ logDir, batchMs: 100 })
  const sent: string[] = []
  // what an older version held: a single function per project, not a list
  ;(old as unknown as { wakers: Map<string, unknown> }).wakers = new Map([["p", async (_session: string, text: string) => void sent.push(text)]])
  const next = new CommandQueue({ logDir, batchMs: 100 })
  next.adopt(old)
  old.dispose()
  try {
    next.runInBackground({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
    for (const start = Date.now(); sent.length === 0 && Date.now() - start < 15_000; ) await new Promise((r) => setTimeout(r, 100))
    expect(sent).toHaveLength(1)
  } finally {
    next.dispose()
  }
}, 30_000)
