import { describe, expect, test } from "bun:test"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { createHttpApi } from "../src/web/api.js"
import { diffParts, hashPart } from "../src/sync-server.js"
import { countsOf, mergeParts, PARTS, splitSnapshot, tabParts, toAgentRow } from "../src/sync.js"

const task = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, title: id, status: "working", parent: null, note: "", sessionID: null, archived: false, agent: null, createdAt: 1, updatedAt: 1, ...over }) as Snapshot["tasks"][number]
const agent = (name: string, over: Record<string, unknown> = {}) =>
  ({ sessionID: `ses_${name}`, name, busy: false, running: 0, lastActive: 5, tasks: [], prs: [], ...over }) as Snapshot["agents"][number]
const job = (id: string) =>
  ({ id, command: "secret command", description: id, weight: "light", cwd: "/private/folder", sessionID: "ses_a", state: "running", queuedAt: 1, startedAt: 2, attempts: 1, restored: false, paused: false, peakMb: 10, budgetMb: 100, agent: "amber" }) as Snapshot["queue"]["jobs"][number]
const finished = (id: string) =>
  ({ id, description: id, weight: "light", exitCode: 0, timedOut: false, cancelled: false, ranMs: 5, logFile: "/home/x/log", finishedAt: 9, peakMb: 3, overBudget: false, projectID: "p", sessionID: "ses_a", agent: "amber" }) as Snapshot["queue"]["recent"][number]

const board = (over: Partial<Snapshot> = {}): Snapshot => ({
  ...emptySnapshot,
  states: [{ id: "waiting_ci", label: "Waiting for CI", description: "", urgency: 0.5, terminal: false }],
  tasks: [task("a"), task("b", { archived: true })],
  agents: [agent("amber", { busy: true, lastActive: 123 }), agent("birch")],
  queue: { capacity: 5, used: 1, freeMemoryMb: 9000, memPercent: 40, cpuPercent: 12, jobs: [job("q1")], recent: [finished("q0")] },
  ...over,
})

describe("splitSnapshot", () => {
  test("cuts the board into the named pieces, and counts what the tab labels show", () => {
    const parts = splitSnapshot(board())
    expect(Object.keys(parts).sort()).toEqual([...PARTS].sort())
    expect(parts.counts).toEqual({ prs: 0, questions: 0, roadmap: 1, agents: 1 })
    expect(parts.usage).toEqual({ capacity: 5, used: 1, freeMemoryMb: 9000, memPercent: 40, cpuPercent: 12 })
  })
  test("a job and a finished command carry only what the board draws: no command line, folder or log path", () => {
    const parts = splitSnapshot(board())
    const text = JSON.stringify([parts.jobs, parts.recent])
    for (const secret of ["secret command", "/private/folder", "/home/x/log"]) expect(text).not.toContain(secret)
    expect(parts.jobs[0]).toMatchObject({ id: "q1", description: "q1", state: "running", agent: "amber" })
    expect(parts.recent[0]).toMatchObject({ id: "q0", exitCode: 0, finishedAt: 9, agent: "amber" })
  })
  test("an agent that is at work does not change with the clock, one that is not keeps its last time", () => {
    const working = agent("a", { busy: true, lastActive: 100 })
    expect(toAgentRow(working).lastActive).toBeNull()
    expect(toAgentRow({ ...working, lastActive: 200 })).toEqual(toAgentRow(working))
    const idle = agent("b", { lastActive: 100 })
    expect(toAgentRow(idle).lastActive).toBe(100)
    expect(toAgentRow(agent("c", { running: 2, lastActive: 7 })).lastActive).toBeNull()
  })
  test("countsOf agrees with what the view used to count itself", () => {
    const snapshot = board({ questions: [{ status: "pending" }, { status: "answered" }] as Snapshot["questions"] })
    expect(countsOf(snapshot)).toEqual({ prs: 0, questions: 1, roadmap: 1, agents: 1 })
  })
})

describe("mergeParts", () => {
  test("the given pieces replace the held ones, the others stay, and the queue is put back together", () => {
    const base = board()
    const merged = mergeParts(base, { tasks: [task("z")], usage: { capacity: 5, used: 3, freeMemoryMb: 1, memPercent: 99, cpuPercent: 1 } })
    expect(merged.tasks.map((t) => t.id)).toEqual(["z"])
    expect(merged.agents).toBe(base.agents)
    expect(merged.queue.used).toBe(3)
    expect(merged.queue.jobs).toBe(base.queue.jobs)
    expect(merged.queue.recent).toBe(base.queue.recent)
  })
  test("merging nothing gives the same board", () => {
    const base = board()
    expect(mergeParts(base, {})).toEqual({ ...base, counts: undefined })
  })
})

describe("diffParts", () => {
  const parts = splitSnapshot(board())
  const all = [...PARTS]
  test("a caller that holds nothing gets every wanted piece, with its hash", () => {
    const { changed } = diffParts(parts, {}, ["tasks", "usage"])
    expect(Object.keys(changed).sort()).toEqual(["tasks", "usage"])
    expect(changed.tasks!.hash).toBe(hashPart(parts.tasks))
    expect(changed.tasks!.data).toEqual(parts.tasks)
  })
  test("a caller that holds the current version gets nothing for it", () => {
    const have = Object.fromEntries(all.map((name) => [name, hashPart(parts[name])]))
    expect(diffParts(parts, have, all).changed).toEqual({})
  })
  test("only the pieces that changed come back", () => {
    const have = Object.fromEntries(all.map((name) => [name, hashPart(parts[name])]))
    const later = splitSnapshot(board({ tasks: [task("a"), task("c")] }))
    expect(Object.keys(diffParts(later, have, all).changed)).toEqual(["tasks", "counts"])
  })
  test("a piece that is not wanted is not sent, an unknown name is ignored, repeats count once", () => {
    const { changed } = diffParts(parts, {}, ["tasks", "tasks", "nope", "__proto__"])
    expect(Object.keys(changed)).toEqual(["tasks"])
  })
  test("a reading of an unchanged board has the same hashes, which is what keeps the answer small", () => {
    const again = splitSnapshot(board({ agents: [agent("amber", { busy: true, lastActive: 99999 }), agent("birch")] }))
    for (const name of PARTS) expect([name, hashPart(again[name])]).toEqual([name, hashPart(parts[name])])
  })
  test("the answer for an unchanged board is tiny next to the whole board", () => {
    const have = Object.fromEntries(all.map((name) => [name, hashPart(parts[name])]))
    expect(JSON.stringify(diffParts(parts, have, all)).length).toBeLessThan(20)
    expect(JSON.stringify(parts).length).toBeGreaterThan(500)
  })
})

describe("what each tab loads", () => {
  test("every tab gets the common pieces and the labels' counts", () => {
    for (const tab of ["prs", "roadmap", "agents", "questions"]) for (const name of ["states", "questions", "jobs", "recent", "usage", "counts", "account"]) expect([tab, tabParts(tab).includes(name as never)]).toEqual([tab, true])
  })
  test("the agents are loaded only where they are shown", () => {
    expect(tabParts("agents")).toContain("agents")
    for (const tab of ["prs", "roadmap", "questions"]) expect(tabParts(tab)).not.toContain("agents")
  })
  test("the big lists are loaded where they are shown, and the Questions tab needs neither", () => {
    expect(tabParts("prs")).toEqual(expect.arrayContaining(["entries", "tasks"]))
    expect(tabParts("roadmap")).toEqual(expect.arrayContaining(["entries", "tasks"]))
    expect(tabParts("questions")).not.toContain("tasks")
    expect(tabParts("questions")).not.toContain("entries")
  })
  test("an unknown tab, or none, gets the PRs tab's pieces", () => {
    expect(tabParts(undefined)).toEqual(tabParts("prs"))
    expect(tabParts("nope")).toEqual(tabParts("prs"))
  })
})

describe("list through sync", () => {
  /** A server with a board that the test can change, counting what each request carried. */
  const server = (initial: Snapshot) => {
    let current = initial
    const calls: { want: string[]; have: Record<string, string>; replyBytes: number }[] = []
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      if (!url.endsWith("/sync")) return new Response("no", { status: 404 })
      const { have, want } = JSON.parse(String(init.body)).input
      const reply = diffParts(splitSnapshot(current), have, want)
      calls.push({ want, have, replyBytes: JSON.stringify(reply).length })
      return Response.json({ output: reply })
    }) as unknown as typeof fetch
    return { calls, fetcher, set: (next: Snapshot) => void (current = next) }
  }
  const make = (s: ReturnType<typeof server>) => createHttpApi({ baseUrl: "http://s:1", password: "p", directory: "/a", fetch: s.fetcher, persistMs: 0 })

  test("the first load brings the pieces the tab reads; the second brings almost nothing when nothing changed", async () => {
    const s = server(board())
    const api = make(s)
    const first = await api.list("prs")
    expect(first.tasks.map((t) => t.id)).toEqual(["a", "b"])
    expect(first.counts).toEqual({ prs: 0, questions: 0, roadmap: 1, agents: 1 })
    expect(first.agents).toEqual([])
    await api.list("prs")
    expect(s.calls[1]!.replyBytes).toBeLessThan(20)
    expect(s.calls[1]!.replyBytes).toBeLessThan(s.calls[0]!.replyBytes / 20)
    api.close()
  })

  test("a change in one piece brings that piece alone, and the rest stay as they were", async () => {
    const s = server(board())
    const api = make(s)
    const first = await api.list("prs")
    s.set(board({ tasks: [task("a"), task("b", { archived: true }), task("c")] }))
    const second = await api.list("prs")
    expect(second.tasks.map((t) => t.id)).toEqual(["a", "b", "c"])
    expect(second.states).toBe(first.states)
    expect(second.queue.jobs).toBe(first.queue.jobs)
    expect(second.counts!.roadmap).toBe(2)
    api.close()
  })

  test("opening another tab brings its pieces, and returning to a tab brings nothing it already holds", async () => {
    const s = server(board())
    const api = make(s)
    expect((await api.list("prs")).agents).toEqual([])
    const agents = await api.list("agents")
    expect(agents.agents.map((a) => a.name)).toEqual(["amber", "birch"])
    expect(s.calls[1]!.want).toContain("agents")
    expect(s.calls[1]!.want).not.toContain("usage-extra")
    // the tasks and entries were held already: the Agents tab asks about them and gets nothing back
    await api.list("prs")
    expect(s.calls[2]!.want).not.toContain("agents")
    // what was loaded for the Agents tab is still there on the PRs tab
    expect(api.cached()!.agents.map((a) => a.name)).toEqual(["amber", "birch"])
    api.close()
  })

  test("a piece the tab does not read is not asked for, so it is neither sent nor counted against the server", async () => {
    const s = server(board())
    const api = make(s)
    await api.list("questions")
    expect(s.calls[0]!.want).not.toContain("tasks")
    expect(s.calls[0]!.want).not.toContain("agents")
    api.close()
  })

  test("the hashes it holds survive a page load with the board, so a reload starts from them", async () => {
    const data = new Map<string, string>()
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }
    const s = server(board())
    const first = createHttpApi({ baseUrl: "http://s:1", password: "p", directory: "/a", fetch: s.fetcher, persistMs: 0, storage })
    await first.list("prs")
    first.close()
    const second = createHttpApi({ baseUrl: "http://s:1", password: "p", directory: "/a", fetch: s.fetcher, persistMs: 0, storage })
    expect(second.cached()!.tasks.length).toBe(2)
    await second.list("prs")
    expect(s.calls[1]!.replyBytes).toBeLessThan(20)
    second.close()
  })
})
