import { describe, expect, test } from "bun:test"
import { ToolTracker } from "../src/busy.js"
import { boardState, parsePr, type PrInfo } from "../src/github.js"
import { rawPrCommand } from "../src/guard.js"
import { watchScript } from "../src/watch.js"
import { watchMessage, watchRefusal } from "../src/watch-rules.js"
import { CommandQueue, loopScript, quote } from "../src/queue.js"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildRoadmap } from "../src/roadmap.js"
import { QuestionStore, wakeText } from "../src/questions.js"
import { renderTree } from "../src/tools/tasks.js"
import { nextWatch, reviewRequestProblem, REVIEW_REQUEST } from "../src/tools/watcher.js"
import { canArchive, deletionScope, normalizeTaskId, roadmapReminder, staleTasks, TaskStore, type Task } from "../src/tasks.js"

const info = (over: Partial<PrInfo> = {}, checks: Partial<PrInfo["checks"]> = {}): PrInfo => ({
  url: "https://github.com/o/r/pull/1",
  number: 1,
  title: "t",
  state: "OPEN",
  draft: false,
  mergeable: "MERGEABLE",
  review: "NONE",
  head: "a",
  base: "main",
  createdAt: 0,
  checks: { total: 1, pass: 1, fail: 0, pending: 0, approval: 0, failing: [], ...checks },
  ...over,
})

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
  status: "working",
  parent: null,
  note: "",
  sessionID: null,
  archived: false,
  createdAt: 0,
  updatedAt: 0,
  ...over,
})

describe("boardState", () => {
  test("closed PRs leave the board", () => expect(boardState(info({ state: "MERGED" }))).toBeUndefined())
  test("conflicts win", () => expect(boardState(info({ mergeable: "CONFLICTING" }, { fail: 1 }))).toBe("resolving_conflicts"))
  test("approval needed asks a human", () => expect(boardState(info({}, { approval: 1 }))).toBe("waiting_human"))
  test("failing checks", () => expect(boardState(info({}, { fail: 1 }))).toBe("fixing_ci"))
  test("changes requested", () => expect(boardState(info({ review: "CHANGES_REQUESTED" }))).toBe("addressing_review"))
  test("pending checks", () => expect(boardState(info({}, { pending: 1 }))).toBe("waiting_ci"))
  test("approved and green", () => expect(boardState(info({ review: "APPROVED" }))).toBe("ready_to_merge"))
  test("green without review", () => expect(boardState(info())).toBe("waiting_review"))
  test("young PR without checks waits for CI", () =>
    expect(boardState(info({ createdAt: Date.now() }, { total: 0, pass: 0 }))).toBe("waiting_ci"))
  test("old PR without checks waits for review", () => expect(boardState(info({}, { total: 0, pass: 0 }))).toBe("waiting_review"))
})

describe("parsePr", () => {
  test("normalizes", () => expect(parsePr("https://github.com/o/r/pull/12/files?x=1#y").url).toBe("https://github.com/o/r/pull/12"))
  test("rejects other urls", () => expect(() => parsePr("https://example.com/x")).toThrow())
})

describe("rawPrCommand", () => {
  test("blocks gh pr create", () => expect(rawPrCommand("gh pr create --title x")).toBe(true))
  test("blocks chained", () => expect(rawPrCommand("cd x && gh pr view 3")).toBe(true))
  test("blocks api on pulls", () => expect(rawPrCommand("gh api repos/o/r/pulls/3/comments")).toBe(true))
  test("allows diff, checkout and list", () => {
    expect(rawPrCommand("gh pr diff 3")).toBe(false)
    expect(rawPrCommand("gh pr checkout 3")).toBe(false)
    expect(rawPrCommand("gh pr list")).toBe(false)
  })
  test("allows unrelated commands", () => expect(rawPrCommand("git push")).toBe(false))
})

describe("scripts", () => {
  test("quote escapes single quotes", () => expect(quote("a'b")).toBe(`'a'\\''b'`))
  test("loopScript keeps the interval at least 1s", () => expect(loopScript("true", 0)).toContain("sleep 1;"))
  test("loopScript stops on any exit code but 1", () => expect(loopScript("x", 5)).toContain("[ $rc -eq 1 ] || exit $rc"))
  test("review watcher needs a baseline", () => expect(() => watchScript("review", "https://github.com/o/r/pull/1")).toThrow())
  test("ci watcher targets the PR", () => expect(watchScript("ci", "https://github.com/o/r/pull/1")).toContain("pull/1"))
})

describe("tasks", () => {
  test("normalizeTaskId lowercases", () => expect(normalizeTaskId(" My-Task ")).toBe("my-task"))
  test("normalizeTaskId rejects bad ids", () => expect(() => normalizeTaskId("a b")).toThrow())
  test("canArchive needs a finished tree", () => {
    const all = [task("a", { status: "completed" }), task("b", { status: "working", parent: "a" })]
    expect(canArchive(all, all[0])).toBe(false)
    all[1].status = "completed"
    expect(canArchive(all, all[0])).toBe(true)
    expect(canArchive(all, all[1])).toBe(false)
  })
})

describe("buildRoadmap", () => {
  test("nests children and puts archived last", () => {
    const rows = buildRoadmap([
      task("old", { status: "completed", archived: true }),
      task("child", { parent: "root", createdAt: 2 }),
      task("root", { createdAt: 1 }),
    ])
    expect(rows.map((r) => r.task.id)).toEqual(["root", "child", "old"])
    expect(rows[1].prefix).toBe("└─ ")
    expect(rows[2].archived).toBe(true)
  })
  test("orphans become roots", () => expect(buildRoadmap([task("x", { parent: "gone" })])[0].depth).toBe(0))
})

describe("ToolTracker", () => {
  test("tracks per session", () => {
    const t = new ToolTracker()
    t.begin("1", "s", "bash")
    expect(t.busy("s")).toBe(true)
    expect(t.busy("other")).toBe(false)
    t.end("1")
    expect(t.busy("s")).toBe(false)
  })
  test("expires stale calls", () => {
    let now = 0
    const t = new ToolTracker(1000, () => now)
    t.begin("1", "s", "bash")
    now = 2000
    expect(t.busy("s")).toBe(false)
    expect(t.size).toBe(0)
  })
  test("abort drops the call", () => {
    const t = new ToolTracker()
    const c = new AbortController()
    t.begin("1", "s", "bash", c.signal)
    c.abort()
    expect(t.busy("s")).toBe(false)
  })
})

describe("watchRefusal", () => {
  test("review watches are never refused", () => expect(watchRefusal(info({}, { approval: 1 }), "review", undefined)).toBeUndefined())
  test("approval blocks ci", () => expect(watchRefusal(info({}, { approval: 1 }), "ci", "waiting_human")).toContain("approve"))
  test("conflicts block ci", () => expect(watchRefusal(info({ mergeable: "CONFLICTING" }), "ci", undefined)).toContain("conflicts"))
  test("merge needs finished CI", () => expect(watchRefusal(info({}, { pending: 1 }), "merge", "waiting_ci")).toContain('Watch "ci" first'))
  test("merge refuses failed CI", () => expect(watchRefusal(info({}, { fail: 1, failing: ["x"] }), "merge", "fixing_ci")).toContain("failed (x)"))
  test("merge needs a review", () => expect(watchRefusal(info({ review: "REVIEW_REQUIRED" }), "merge", undefined)).toContain("approving review"))
  test("merge refuses changes requested", () => expect(watchRefusal(info({ review: "CHANGES_REQUESTED" }), "merge", undefined)).toContain("requested changes"))
  test("green approved merge is allowed", () => expect(watchRefusal(info({ review: "APPROVED" }), "merge", "ready_to_merge")).toBeUndefined())
  test("conflicts block merge", () => expect(watchRefusal(info({ mergeable: "CONFLICTING" }), "merge", undefined)).toContain("conflicts"))
})

describe("watchMessage", () => {
  test("merged", () => expect(watchMessage("ci", info({ state: "MERGED" }), undefined, 1, undefined)).toContain("merged"))
  test("ci passed points at review", () => expect(watchMessage("ci", info(), "waiting_review", 1, undefined)).toContain('watch "review"'))
  test("ci passed and approved points at merge", () =>
    expect(watchMessage("ci", info({ review: "APPROVED" }), "ready_to_merge", 1, undefined)).toContain('watch "merge"'))
  test("ci failure names the checks", () =>
    expect(watchMessage("ci", info({}, { fail: 1, failing: ["build"] }), "fixing_ci", 1, undefined)).toContain("build"))
  test("timeout", () => expect(watchMessage("ci", info(), "waiting_ci", 60, "timeout")).toContain("timed out"))
  test("review feedback", () => expect(watchMessage("review", info(), "waiting_review", 1, undefined)).toContain("pr_conversations"))
})

describe("nextWatch", () => {
  test("review comes first until the PR is approved", () => {
    expect(nextWatch(info({ review: "NONE" }))).toBe("review")
    expect(nextWatch(info({ review: "REVIEW_REQUIRED" }, { total: 1, pass: 1 }))).toBe("review")
    expect(nextWatch(info({ review: "CHANGES_REQUESTED" }))).toBe("review")
  })
  test("approved: ci while it runs, then merge", () => {
    expect(nextWatch(info({ review: "APPROVED" }, { total: 1, pending: 1 }))).toBe("ci")
    expect(nextWatch(info({ review: "APPROVED" }, { total: 1, pass: 1 }))).toBe("merge")
  })
  test("approved but blocked needs a person", () => {
    expect(nextWatch(info({ review: "APPROVED", mergeable: "CONFLICTING" }))).toBeUndefined()
    expect(nextWatch(info({ review: "APPROVED" }, { total: 1, fail: 1 }))).toBeUndefined()
    expect(nextWatch(info({ review: "APPROVED" }, { total: 1, approval: 1 }))).toBeUndefined()
  })
  test("closed PRs need nothing", () => {
    expect(nextWatch(info({ state: "MERGED" }))).toBeUndefined()
  })
})

const until = async (done: () => boolean, ms = 20_000) => {
  for (const start = Date.now(); !done(); ) {
    if (Date.now() - start > ms) throw new Error("timed out waiting")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe("tools never block", () => {
  const memory = () => {
    const data = new Map<string, unknown>()
    return { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
  }
  const input = { sessionID: "ses_x", agent: "Alma", branch: null, question: "Which one?", context: "", options: [{ label: "A", recommended: true }] }

  test("a queued command returns its id at once and its result arrives as a message", async () => {
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")) })
    const messages: string[] = []
    queue.attach("p", async (_session, text) => void messages.push(text))
    try {
      const id = queue.runInBackground({ command: "echo hi", wrapped: "echo hi", description: "Say hi", weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      expect(id).toMatch(/^q\d+$/)
      expect(messages).toEqual([])
      await until(() => messages.length > 0)
      expect(messages[0]).toContain("# Queued Command Result")
      expect(messages[0]).toContain(id)
      expect(messages[0]).toContain("hi")
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("a dropped job is reported as a message too", async () => {
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")) })
    const messages: string[] = []
    queue.attach("p", async (_session, text) => void messages.push(text))
    try {
      const id = queue.runInBackground({ command: "sleep 30", wrapped: "sleep 30", description: "Sleep", weight: "light", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      const waiting = queue.runInBackground({ command: "sleep 30", wrapped: "sleep 30", description: "Later", weight: "heavy", cwd: tmpdir(), sessionID: "ses_x", projectID: "p" })
      expect(queue.stop(waiting, "p")).toBe("dropped")
      await until(() => messages.some((m) => m.includes("# Queued Command Dropped")))
      queue.stop(id, "p")
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("board_ask stores the question and returns it at once", async () => {
    const store = new QuestionStore(memory(), "questions")
    const question = await store.ask(input)
    expect(question.status).toBe("pending")
    expect((await store.list()).map((q) => q.id)).toEqual([question.id])
  })

  test("the human's answer is closed, marked undelivered, and worded for the agent", async () => {
    const store = new QuestionStore(memory(), "questions")
    const asked = await store.ask(input)
    const closed = await store.close(asked.id, { status: "answered", answer: "A" })
    expect(closed?.question.delivered).toBe(false)
    expect((await store.undelivered()).map((q) => q.id)).toEqual([asked.id])
    expect(wakeText(closed!.question)).toContain("# Question Answered")
    expect(wakeText(closed!.question)).toContain("A")
    await store.markDelivered(asked.id)
    expect(await store.undelivered()).toEqual([])
    const dismissed = await store.ask(input)
    expect(wakeText((await store.close(dismissed.id, { status: "dismissed" }))!.question)).toContain("# Question Dismissed")
  })
})

describe("merging wake-ups", () => {
  const job = (queue: CommandQueue, projectID: string, sessionID: string, n: number) =>
    queue.runInBackground({ command: "true", wrapped: "true", description: `Job ${n}`, weight: "watch", cwd: tmpdir(), sessionID, projectID })
  const fresh = () => new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 400 })

  test("results and answers for one session that arrive together are one prompt", async () => {
    // Finished jobs are noticed once a second, so the window has to be longer than that to catch them with the answer.
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")), batchMs: 2500 })
    const sent: { session: string; text: string }[] = []
    const done: string[] = []
    queue.attach("p", async (session, text) => void sent.push({ session, text }))
    try {
      queue.deliverLater({ id: "question:1", projectID: "p", sessionID: "ses_a", text: "# Question Answered\n\nA", done: () => void done.push("q1") })
      job(queue, "p", "ses_a", 1)
      job(queue, "p", "ses_a", 2)
      job(queue, "p", "ses_b", 3)
      await until(() => sent.length >= 2 && done.length === 1)
      const a = sent.filter((s) => s.session === "ses_a")
      expect(a).toHaveLength(1)
      expect(a[0].text.split("\n\n---\n\n")).toHaveLength(3)
      expect(a[0].text).toContain("# Question Answered")
      expect(sent.filter((s) => s.session === "ses_b")).toHaveLength(1)
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("a message that could not be sent stays queued and goes out merged with the next one", async () => {
    const queue = fresh()
    const sent: string[] = []
    let fail = true
    const done: string[] = []
    queue.attach("p", async (_session, text) => {
      if (fail) throw new Error("busy")
      sent.push(text)
    })
    try {
      queue.deliverLater({ id: "question:1", projectID: "p", sessionID: "ses_a", text: "first", done: () => void done.push("q1") })
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(sent).toEqual([])
      expect(done).toEqual([])
      fail = false
      queue.deliverLater({ id: "question:2", projectID: "p", sessionID: "ses_a", text: "second" })
      queue.retry()
      await until(() => sent.length > 0)
      expect(sent).toEqual(["first\n\n---\n\nsecond"])
      await until(() => done.length === 1)
    } finally {
      queue.dispose()
    }
  }, 30_000)

  test("the same message is not queued twice", async () => {
    const queue = fresh()
    const sent: string[] = []
    queue.attach("p", async (_session, text) => void sent.push(text))
    try {
      for (let i = 0; i < 3; i++) queue.deliverLater({ id: "question:1", projectID: "p", sessionID: "ses_a", text: "once" })
      await until(() => sent.length > 0)
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(sent).toEqual(["once"])
    } finally {
      queue.dispose()
    }
  }, 30_000)
})

describe("deleting a task", () => {
  const tree = [task("root"), task("child", { parent: "root", status: "pending" }), task("grand", { parent: "child" }), task("other")]
  const memory = () => {
    const data = new Map<string, unknown>()
    return { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
  }

  test("the scope is the subtree and the PRs attached anywhere in it", () => {
    const entries = [{ task: "root", url: "a" }, { task: "grand", url: "b" }, { task: "other", url: "c" }]
    const scope = deletionScope(tree, entries, "root")
    expect(scope.subtasks.map((s) => s.id)).toEqual(["child", "grand"])
    expect(scope.prs.map((e) => e.url)).toEqual(["a", "b"])
    expect(deletionScope(tree, entries, "other").subtasks).toEqual([])
  })

  test("task_remove still refuses an active subtask, a forced delete does not", async () => {
    const store = new TaskStore(memory(), "tasks")
    for (const item of tree) await store.upsert({ id: item.id, title: item.title, status: item.status, parent: item.parent ?? undefined }, null)
    await expect(store.remove("root")).rejects.toThrow(/not completed/)
    const removed = await store.remove("root", { force: true })
    expect(removed?.removedSubtasks.map((s) => s.id).toSorted()).toEqual(["child", "grand"])
    expect((await store.list()).map((s) => s.id)).toEqual(["other"])
  })

  test("deleting a task that is already gone answers undefined", async () => {
    expect(await new TaskStore(memory(), "tasks").remove("nope", { force: true })).toBeUndefined()
  })
})

describe("CommandQueue history", () => {
  const job = (queue: CommandQueue, projectID: string, n: number) =>
    queue.runInBackground({ command: "true", wrapped: "true", description: `Job ${n}`, weight: "watch", cwd: tmpdir(), sessionID: "ses_x", projectID })

  test("keeps the last 50 finished jobs per project, newest first, and one project does not push out another", async () => {
    const queue = new CommandQueue({ logDir: mkdtempSync(join(tmpdir(), "board-queue-")) })
    try {
      job(queue, "other", 0)
      for (let i = 1; i <= 55; i++) job(queue, "mine", i)
      await until(() => queue.snapshot().jobs.length === 0 && queue.snapshot("mine").recent.length === 50)
      const mine = queue.snapshot("mine").recent
      expect(mine).toHaveLength(50)
      expect(new Set(mine.map((r) => r.id)).size).toBe(50)
      expect(queue.snapshot("other").recent).toHaveLength(1)
    } finally {
      queue.dispose()
    }
  }, 30_000)
})

describe("renderTree owners", () => {
  const all = [
    task("mine", { sessionID: "ses_a" }),
    task("child", { parent: "mine", sessionID: "ses_b", status: "pending" }),
    task("theirs", { sessionID: "ses_b" }),
    task("old", { sessionID: "ses_c", status: "completed", archived: true }),
    task("loose"),
  ]
  const owners = { ses_a: "Alma", ses_b: "Otis" }

  test("marks the asking agent's tasks and names everyone else", () => {
    const lines = renderTree(all, [], { owners, me: "ses_a" }).split("\n")
    expect(lines[0]).toBe("mine [working] mine · Alma (you)")
    expect(lines[1]).toBe("  child [pending] child · Otis")
    expect(lines[2]).toBe("theirs [working] theirs · Otis")
  })

  test("shows no owner for a task nobody owns, and labels archived tasks", () => {
    const lines = renderTree(all, [], { owners, me: "ses_a" }).split("\n")
    expect(lines).toContain("old [archived] old")
    expect(lines).toContain("loose [working] loose")
  })

  test("keeps the PRs and the note", () => {
    const out = renderTree([task("a", { note: "half done", sessionID: "ses_a" })], [{ task: "a", pr: 7, url: "u", state: "x" }], { owners, me: "ses_b" })
    expect(out).toBe("a [working] a — half done (PRs: #7) · Alma")
  })
})

describe("the board keeps the roadmap current by itself", () => {
  const memory = () => {
    const data = new Map<string, unknown>()
    return { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
  }
  const store = async (...items: { id: string; status: Task["status"]; parent?: string }[]) => {
    const s = new TaskStore(memory(), "tasks")
    for (const i of items) await s.upsert({ id: i.id, title: i.id, status: i.status, parent: i.parent }, "ses_a")
    return s
  }
  const status = async (s: TaskStore, id: string) => (await s.get(id))?.status

  test("a task with a new PR moves from working or pending to in_review, and nothing else is touched", async () => {
    const s = await store({ id: "a", status: "working" }, { id: "b", status: "pending" }, { id: "c", status: "blocked" }, { id: "d", status: "completed" })
    for (const id of ["a", "b", "c", "d"]) await s.setStatus(id, "in_review", ["working", "pending"])
    expect([await status(s, "a"), await status(s, "b"), await status(s, "c"), await status(s, "d")]).toEqual(["in_review", "in_review", "blocked", "completed"])
  })

  test("the last merged PR completes an in_review task", async () => {
    const s = await store({ id: "a", status: "in_review" })
    expect((await s.finish("a", 0))?.status).toBe("completed")
    expect(await status(s, "a")).toBe("completed")
  })

  test("it does not complete a task that has another PR, an unfinished subtask, or is not in review", async () => {
    const s = await store({ id: "a", status: "in_review" }, { id: "kid", status: "working", parent: "a" }, { id: "w", status: "working" }, { id: "x", status: "in_review" })
    expect(await s.finish("a", 0)).toBeUndefined()
    expect(await s.finish("w", 0)).toBeUndefined()
    expect(await s.finish("x", 1)).toBeUndefined()
    expect([await status(s, "a"), await status(s, "w"), await status(s, "x")]).toEqual(["in_review", "working", "in_review"])
    await s.upsert({ id: "kid", title: "kid", status: "completed" }, "ses_a")
    expect((await s.finish("a", 0))?.status).toBe("completed")
  })

  test("a task of an agent is stale when it says working and was not touched for the period", () => {
    const now = 100 * 3_600_000, h = 3_600_000
    const all = [
      task("old", { sessionID: "ses_a", updatedAt: now - 5 * h }),
      task("fresh", { sessionID: "ses_a", updatedAt: now - 1 * h }),
      task("blocked", { sessionID: "ses_a", status: "blocked", updatedAt: 0 }),
      task("other", { sessionID: "ses_b", updatedAt: 0 }),
      task("gone", { sessionID: "ses_a", updatedAt: 0, archived: true }),
    ]
    expect(staleTasks(all, "ses_a", now, 4 * h).map((t) => t.id)).toEqual(["old"])
  })
})

describe("roadmap reminder", () => {
  const h = 3_600_000

  test("there is no reminder when no task is stale", () => expect(roadmapReminder([], 0)).toBeUndefined())

  test("it lists each stale task with its age and says what to do", () => {
    const text = roadmapReminder([task("a", { title: "Parser", updatedAt: 0 }), task("b", { title: "Lexer", updatedAt: 3 * h })], 7 * h)!
    expect(text).toContain("# Reminder: check the roadmap")
    expect(text).toContain("- a: Parser (last updated 7h ago)")
    expect(text).toContain("- b: Lexer (last updated 4h ago)")
    expect(text).toContain("task_update")
  })
})

describe("reviewRequestProblem", () => {
  const ok = (body: string) => expect(reviewRequestProblem(body)).toBeUndefined()
  const bad = (body: string) => expect(reviewRequestProblem(body)).toContain('STARTS with "@claude review"')

  test("a request that starts with @claude review is fine", () => {
    ok("@claude review this pull request.")
    ok("@claude review head 24cbc255a3b1d84551b3c430f2a742fa5690e14f")
    ok("  \n@claude review again: I fixed the two comments\n\nRound 1 notes")
    ok(REVIEW_REQUEST)
  })

  test("a request with the mention later or worded differently is refused", () => {
    bad("Round 1 on head `71855`: 1 blocking.\n\n@claude review head 24cbc")
    bad("@claude please review this pull request.")
    bad("Hi @claude, can you look again?")
    bad("@claude, review it")
    bad("@Claude Review")
  })

  test("text that does not ask Claude for anything is left alone", () => {
    ok("Fixed the queue comments, ready for another look.")
    ok("The review by Claude found two issues.")
    ok("See claude@example.com for details")
    ok("this is not an @claude-ish mention")
    ok("")
  })
})
