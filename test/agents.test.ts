import { describe, expect, test } from "bun:test"
import { activity, buildAgents, isActive, lastSeen, runningJobs, turnEnded } from "../src/agents.js"
import type { Entry } from "../src/store.js"
import type { Task } from "../src/tasks.js"

const MIN = 60_000
const NOW = 1_000_000_000_000

const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, status: "working", parent: null, note: "", sessionID: "ses_a", archived: false, createdAt: 0, updatedAt: 0, ...over })
const pr = (n: number, over: Partial<Entry> = {}): Entry => ({ url: `https://github.com/o/r/pull/${n}`, pr: n, task: "t", title: `PR ${n}`, state: "waiting_review", note: "", sessionID: "ses_a", updatedAt: 0, ...over })

describe("activity", () => {
  test("a turn that started after the last one ended is busy, and the agent is active right now", () => {
    expect(activity({ busy: NOW - 2 * MIN, idle: NOW - 30 * MIN, updated: NOW - 5_000 }, NOW)).toEqual({ busy: true, lastActive: NOW })
    expect(activity({ busy: NOW - 2 * MIN, updated: NOW - 5_000 }, NOW)).toEqual({ busy: true, lastActive: NOW })
  })

  test("an idle session was last active when its last turn ended", () => {
    expect(activity({ busy: NOW - 40 * MIN, idle: NOW - 30 * MIN, updated: NOW - 29 * MIN }, NOW)).toEqual({ busy: false, lastActive: NOW - 30 * MIN })
  })

  test("a turn that never ended and has been silent for ten minutes is stuck, not busy; it was last active when it last changed", () => {
    expect(activity({ busy: NOW - 3 * 60 * MIN, idle: NOW - 4 * 60 * MIN, updated: NOW - 3 * 60 * MIN }, NOW)).toEqual({ busy: false, lastActive: NOW - 3 * 60 * MIN })
  })

  test("a long turn that keeps changing stays busy", () => {
    expect(activity({ busy: NOW - 3 * 60 * MIN, idle: NOW - 4 * 60 * MIN, updated: NOW - MIN }, NOW).busy).toBe(true)
  })

  test("no times at all is unknown, not now", () => {
    expect(activity(undefined, NOW)).toEqual({ busy: false, lastActive: null })
    expect(activity({}, NOW)).toEqual({ busy: false, lastActive: null })
  })
})

describe("buildAgents", () => {
  const base = { names: { ses_a: "Alma", ses_b: "Otis", ses_c: "Rune" }, now: NOW }

  test("each agent gets its own open tasks and PRs, the tasks in progress first", () => {
    const agents = buildAgents({
      ...base,
      tasks: [task("later", { status: "pending", updatedAt: 5 }), task("now", { status: "working", updatedAt: 1 }), task("review", { status: "in_review", updatedAt: 9 }), task("done", { status: "completed" }), task("old", { archived: true }), task("theirs", { sessionID: "ses_b" })],
      entries: [pr(1, { updatedAt: 1 }), pr(2, { updatedAt: 7 }), pr(3, { sessionID: "ses_b" })],
      times: { ses_a: { busy: NOW - 1000, updated: NOW - 100 }, ses_b: { busy: NOW - 9 * MIN, idle: NOW - 8 * MIN }, ses_c: undefined },
    })
    const alma = agents.find((a) => a.name === "Alma")!
    expect(alma.tasks.map((t) => t.id)).toEqual(["now", "review", "later"])
    expect(alma.prs.map((p) => p.pr)).toEqual([2, 1])
    expect(alma.busy).toBe(true)
    expect(agents.find((a) => a.name === "Otis")!.tasks.map((t) => t.id)).toEqual(["theirs"])
  })

  test("busy agents come first, then the most recently active", () => {
    const agents = buildAgents({
      ...base,
      tasks: [task("a"), task("b", { sessionID: "ses_b" }), task("c", { sessionID: "ses_c" })],
      entries: [],
      times: { ses_a: { busy: 1, idle: NOW - 90 * MIN }, ses_b: { busy: NOW - 1000, updated: NOW - 50 }, ses_c: { busy: 1, idle: NOW - 5 * MIN } },
    })
    expect(agents.map((a) => a.name)).toEqual(["Otis", "Rune", "Alma"])
  })

  test("an agent whose session is gone is left out, one whose session cannot be read is kept with an unknown time", () => {
    const agents = buildAgents({ ...base, tasks: [task("a"), task("c", { sessionID: "ses_c" })], entries: [], times: { ses_a: null, ses_b: null, ses_c: undefined } })
    expect(agents.map((a) => a.name)).toEqual(["Rune"])
    expect(agents[0].lastActive).toBeNull()
  })

  test("an agent with nothing open is listed only while it was active in the last day", () => {
    const recent = buildAgents({ ...base, tasks: [], entries: [], times: { ses_a: { idle: NOW - 3 * 60 * MIN }, ses_b: { idle: NOW - 30 * 60 * MIN }, ses_c: { idle: NOW - 10 * MIN } } })
    expect(recent.map((a) => a.name)).toEqual(["Rune", "Alma"])
  })

  test("an agent that finished everything but is old still shows when it has an open PR", () => {
    const agents = buildAgents({ ...base, tasks: [], entries: [pr(1)], times: { ses_a: { idle: NOW - 30 * 60 * MIN }, ses_b: null, ses_c: null } })
    expect(agents.map((a) => a.name)).toEqual(["Alma"])
  })
})

describe("lastSeen", () => {
  const at = (ago: number) => ({ busy: false, running: 0, lastActive: NOW - ago })
  test("says working now while busy, and how long ago otherwise", () => {
    expect(lastSeen({ busy: true, running: 0, lastActive: NOW }, NOW)).toBe("working now")
    expect(lastSeen(at(2_000), NOW)).toBe("just now")
    expect(lastSeen(at(40_000), NOW)).toBe("active 40s ago")
    expect(lastSeen(at(12 * MIN), NOW)).toBe("active 12m ago")
    expect(lastSeen(at(5 * 60 * MIN), NOW)).toBe("active 5h ago")
    expect(lastSeen(at(3 * 24 * 60 * MIN), NOW)).toBe("active 3d ago")
  })
  test("says so when the time is not known", () => expect(lastSeen({ busy: false, running: 0, lastActive: null }, NOW)).toBe("activity unknown"))
})

describe("running commands make an agent active", () => {
  const job = (sessionID: string, over: Record<string, unknown> = {}) => ({ sessionID, state: "running", weight: "light", paused: false, ...over })

  test("only running, unpaused commands that are not watchers are counted, per session", () => {
    expect(runningJobs([job("ses_a"), job("ses_a", { weight: "heavy" }), job("ses_b"), job("ses_a", { state: "queued" }), job("ses_a", { paused: true }), job("ses_a", { weight: "watch" })])).toEqual({ ses_a: 2, ses_b: 1 })
    expect(runningJobs([])).toEqual({})
  })

  test("an idle agent with a running command is active, says so, and counts as active just now", () => {
    const [agent] = buildAgents({
      names: { ses_a: "Alma" }, tasks: [], entries: [], now: NOW,
      times: { ses_a: { busy: NOW - 90 * MIN, idle: NOW - 60 * MIN } },
      running: { ses_a: 2 },
    })
    expect(agent.busy).toBe(false)
    expect(isActive(agent)).toBe(true)
    expect(agent.lastActive).toBe(NOW)
    expect(lastSeen(agent, NOW)).toBe("running 2 commands")
    expect(lastSeen({ ...agent, running: 1 }, NOW)).toBe("running a command")
  })

  test("a working session still says working now, and it lists with nothing else open", () => {
    const [agent] = buildAgents({ names: { ses_a: "Alma" }, tasks: [], entries: [], now: NOW, times: { ses_a: { busy: NOW - 1000, updated: NOW - 50 } }, running: { ses_a: 3 } })
    expect(lastSeen(agent, NOW)).toBe("working now")
    expect(agent.running).toBe(3)
  })

  test("an agent with a running command is listed even when its session was idle for days and it has nothing open", () => {
    const agents = buildAgents({ names: { ses_a: "Alma", ses_b: "Otis" }, tasks: [], entries: [], now: NOW, times: { ses_a: { idle: NOW - 5 * 24 * 60 * MIN }, ses_b: { idle: NOW - 5 * 24 * 60 * MIN } }, running: { ses_a: 1 } })
    expect(agents.map((a) => a.name)).toEqual(["Alma"])
  })

  test("active agents sort before idle ones whatever their last active time", () => {
    const agents = buildAgents({
      names: { ses_a: "Alma", ses_b: "Otis", ses_c: "Rune" }, tasks: [task("a"), task("b", { sessionID: "ses_b" }), task("c", { sessionID: "ses_c" })], entries: [], now: NOW,
      times: { ses_a: { idle: NOW - MIN }, ses_b: { idle: NOW - 2 * MIN }, ses_c: { idle: NOW - 50 * MIN } },
      running: { ses_c: 1 },
    })
    expect(agents.map((a) => a.name)).toEqual(["Rune", "Alma", "Otis"])
  })
})

describe("turnEnded", () => {
  test("a session whose last turn ended is not running anything, a session in a turn is", () => {
    expect(turnEnded({ busy: 100, idle: 200 })).toBe(true)
    expect(turnEnded({ busy: 100, idle: 100 })).toBe(true)
    expect(turnEnded({ busy: 300, idle: 200 })).toBe(false)
    expect(turnEnded({ busy: 300 })).toBe(false)
  })
  test("a session that never ran a turn has none to end, and one OpenCode could not be asked about is unknown", () => {
    expect(turnEnded({})).toBe(true)
    expect(turnEnded({ idle: 5 })).toBe(true)
    expect(turnEnded(undefined)).toBe(false)
  })
})
