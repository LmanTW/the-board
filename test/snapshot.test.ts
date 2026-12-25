import { describe, expect, test } from "bun:test"
import { emptySnapshot, shareStructure, type Snapshot } from "../src/board.ts"

const task = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, status: "working", parent: null, note: "", sessionID: "ses_a", archived: false, agent: "Alma", createdAt: 1, updatedAt: 1, ...over })
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  ...emptySnapshot,
  states: [{ id: "waiting_ci", label: "Waiting for CI", description: "", urgency: 0.5, terminal: false }],
  tasks: [task("a"), task("b"), task("c")] as Snapshot["tasks"],
  agents: [{ sessionID: "ses_a", name: "Alma", busy: false, running: 0, lastActive: 5, tasks: [], prs: [] }],
  ...over,
})
const copy = (value: Snapshot) => JSON.parse(JSON.stringify(value)) as Snapshot

describe("shareStructure", () => {
  test("an identical reload gives back the very same parts and tasks", () => {
    const before = snapshot()
    const after = shareStructure(before, copy(before))
    expect(after.tasks).toBe(before.tasks)
    expect(after.states).toBe(before.states)
    expect(after.agents).toBe(before.agents)
    expect(after.queue).toBe(before.queue)
    expect(after).toEqual(before)
  })

  test("a changed task is new and every other task keeps its object", () => {
    const before = snapshot()
    const next = copy(before)
    next.tasks[1] = task("b", { status: "completed" }) as Snapshot["tasks"][number]
    const after = shareStructure(before, next)
    expect(after.tasks).not.toBe(before.tasks)
    expect(after.tasks[0]).toBe(before.tasks[0])
    expect(after.tasks[2]).toBe(before.tasks[2])
    expect(after.tasks[1]).toEqual(next.tasks[1])
    expect(after.tasks[1]).not.toBe(before.tasks[1])
  })

  test("an added or removed task shows up and the others are kept", () => {
    const before = snapshot()
    const added = shareStructure(before, { ...copy(before), tasks: [...copy(before).tasks, task("d")] as Snapshot["tasks"] })
    expect(added.tasks.map((t) => t.id)).toEqual(["a", "b", "c", "d"])
    expect(added.tasks[0]).toBe(before.tasks[0])
    const removed = shareStructure(before, { ...copy(before), tasks: copy(before).tasks.slice(1) })
    expect(removed.tasks.map((t) => t.id)).toEqual(["b", "c"])
    expect(removed.tasks[0]).toBe(before.tasks[1])
  })

  test("tasks that change places keep their objects and the new order", () => {
    const before = snapshot()
    const reordered = copy(before)
    reordered.tasks.reverse()
    const after = shareStructure(before, reordered)
    expect(after.tasks.map((t) => t.id)).toEqual(["c", "b", "a"])
    expect(after.tasks[0]).toBe(before.tasks[2])
    expect(after.tasks[2]).toBe(before.tasks[0])
  })

  test("a change in one part leaves the other parts shared", () => {
    const before = snapshot()
    const next = copy(before)
    next.queue = { ...next.queue, cpuPercent: 40 }
    const after = shareStructure(before, next)
    expect(after.queue.cpuPercent).toBe(40)
    expect(after.tasks).toBe(before.tasks)
    expect(after.agents).toBe(before.agents)
  })

  test("a change inside an agent is seen, even though its session id is the same", () => {
    const before = snapshot()
    const next = copy(before)
    next.agents[0] = { ...next.agents[0], running: 2 }
    const after = shareStructure(before, next)
    expect(after.agents[0].running).toBe(2)
    expect(after.agents).not.toBe(before.agents)
  })

  test("the first load from an empty snapshot gives the loaded data", () => {
    const loaded = snapshot()
    expect(shareStructure(emptySnapshot, loaded)).toEqual(loaded)
  })
})
