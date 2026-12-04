import { JsonStore } from "./json-store.js"

export const TASK_STATUSES = [
  { id: "blocked", label: "Blocked", description: "Cannot continue until something outside the task changes.", urgency: 0.1 },
  { id: "in_review", label: "In review", description: "Work is done and a PR is waiting for review or merge.", urgency: 0.5 },
  { id: "working", label: "Working", description: "An agent is working on it now.", urgency: 0.85 },
  { id: "pending", label: "Pending", description: "Planned, but nobody has started it.", urgency: 0.95 },
  { id: "completed", label: "Completed", description: "Finished: the work is done and its PRs are merged. The task stays on the roadmap as a record.", urgency: 1 },
] as const

export type TaskStatusID = (typeof TASK_STATUSES)[number]["id"]
export const TASK_STATUS_IDS = TASK_STATUSES.map((s) => s.id) as TaskStatusID[]

export type Task = {
  id: string
  title: string
  status: TaskStatusID
  parent: string | null
  note: string
  sessionID: string | null
  archived: boolean
  agent?: string | null
  createdAt: number
  updatedAt: number
}

export const normalizeTaskId = (raw: string) => {
  const id = raw.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id))
    throw new Error(`invalid task id "${raw}": use lowercase letters, digits, "-", "_" or "." (at most 64 characters)`)
  return id
}

export const canArchive = (all: Task[], task: Task) => {
  if (task.archived || task.status !== "completed") return false
  if (task.parent && all.some((t) => t.id === task.parent)) return false
  const open = (id: string): boolean => all.some((t) => t.parent === id && (t.status !== "completed" || open(t.id)))
  return !open(task.id)
}

/** Tasks of one session that say "working" but have not been touched for `maxAgeMs`: the agent most likely forgot to update them. */
export const staleTasks = (all: Task[], sessionID: string, now: number, maxAgeMs: number) =>
  all.filter((t) => !t.archived && t.sessionID === sessionID && t.status === "working" && now - t.updatedAt > maxAgeMs)

/** The reminder that goes with a wake-up: the tasks of the session that say "working" but have not changed for hours. */
export const roadmapReminder = (stale: Task[], now: number) =>
  stale.length === 0
    ? undefined
    : [
        "# Reminder: check the roadmap",
        "These tasks of yours still say \"working\" but have not changed for hours:",
        stale.map((t) => `- ${t.id}: ${t.title} (last updated ${Math.round((now - t.updatedAt) / 3_600_000)}h ago)`).join("\n"),
        "Update each one with task_update now: completed if it is done, in_review if its PR is open, blocked if something stops it, pending if you have not started. If \"working\" is still right, call task_update once more so the board knows.",
      ].join("\n\n")

/** What deleting a task takes with it: its subtasks, and the PRs on the board attached to it or to them. */
export const deletionScope = <E extends { task: string }>(all: Task[], entries: E[], id: string) => {
  const subtasks: Task[] = []
  const walk = (parent: string) => {
    for (const child of all.filter((t) => t.parent === parent)) {
      subtasks.push(child)
      walk(child.id)
    }
  }
  walk(id)
  const family = new Set([id, ...subtasks.map((t) => t.id)])
  return { subtasks, prs: entries.filter((e) => family.has(e.task)) }
}

export class TaskStore extends JsonStore<Task[]> {
  private tasks: Task[] = []

  private async refresh() {
    const stored = await this.readRaw()
    this.tasks = Array.isArray(stored)
      ? stored
          .filter((t) => typeof t.id === "string" && typeof t.title === "string" && TASK_STATUS_IDS.includes(t.status))
          .map((t) => ({ ...t, archived: t.archived === true }))
      : []
  }

  list() {
    return this.exclusive(async () => {
      await this.refresh()
      return this.tasks.toSorted((a, b) => a.createdAt - b.createdAt)
    })
  }

  get(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.tasks.find((t) => t.id === id)
    })
  }

  upsert(
    input: { id: string; title: string; status: TaskStatusID; parent?: string; note?: string },
    sessionID: string | null,
  ) {
    return this.exclusive(() => this.write(input, sessionID))
  }

  private async write(
    input: { id: string; title: string; status: TaskStatusID; parent?: string; note?: string },
    sessionID: string | null,
  ) {
    await this.refresh()
    const id = normalizeTaskId(input.id)
    const title = input.title.trim()
    if (!title) throw new Error("title is required")
    if (!TASK_STATUS_IDS.includes(input.status)) throw new Error(`unknown status ${input.status}`)

    let parent: string | null | undefined
    if (input.parent !== undefined) {
      if (input.parent.trim() === "") parent = null
      else {
        parent = normalizeTaskId(input.parent)
        if (parent === id) throw new Error("a task cannot be its own parent")
        if (!this.tasks.some((t) => t.id === parent))
          throw new Error(`unknown parent task "${parent}": create it with task_update first`)
        for (let up = this.tasks.find((t) => t.id === parent); up; up = this.tasks.find((t) => t.id === up!.parent))
          if (up.parent === id) throw new Error(`"${parent}" is a subtask of "${id}", so it cannot become its parent`)
      }
    }

    let task = this.tasks.find((t) => t.id === id)
    const created = !task
    const now = Date.now()
    if (!task) {
      task = { id, title, status: input.status, parent: null, note: "", sessionID, archived: false, createdAt: now, updatedAt: now }
      this.tasks.push(task)
    }
    task.title = title
    task.status = input.status
    if (task.status !== "completed") task.archived = false
    if (parent !== undefined) task.parent = parent
    if (input.note !== undefined) task.note = input.note.trim()
    if (!task.sessionID) task.sessionID = sessionID
    task.updatedAt = now
    await this.save()
    return { task, created }
  }

  private below(id: string) {
    const found: Task[] = []
    const walk = (parent: string) => {
      for (const child of this.tasks.filter((t) => t.parent === parent)) {
        found.push(child)
        walk(child.id)
      }
    }
    walk(id)
    return found
  }

  descendants(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.below(normalizeTaskId(id))
    })
  }

  /** Removes a task and everything below it. Without `force`, it refuses while a subtask is not completed. */
  remove(id: string, { force = false }: { force?: boolean } = {}) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task) return undefined
      const below = this.below(key)
      const open = force ? [] : below.filter((t) => t.status !== "completed")
      if (open.length)
        throw new Error(
          `task "${key}" still has ${open.length} subtask${open.length === 1 ? "" : "s"} that ${open.length === 1 ? "is" : "are"} not completed (${open.map((t) => `${t.id}: ${t.status}`).join(", ")}): complete, remove or move ${open.length === 1 ? "it" : "them"} first`,
        )
      const gone = new Set([task, ...below])
      this.tasks = this.tasks.filter((t) => !gone.has(t))
      await this.save()
      return { task, removedSubtasks: below }
    })
  }

  /** Changes a status the plugin knows the answer to, only when the task is in one of `from`. Returns the task when it changed. */
  setStatus(id: string, status: TaskStatusID, from: TaskStatusID[]) {
    return this.exclusive(async () => {
      await this.refresh()
      const task = this.tasks.find((t) => t.id === normalizeTaskId(id))
      if (!task || !from.includes(task.status)) return undefined
      task.status = status
      task.updatedAt = Date.now()
      await this.save()
      return task
    })
  }

  /**
   * The last PR of a task merged. The task is completed when it said its work was done (in_review), no other PR of it is
   * still on the board and every subtask is completed. Anything else is a decision for the agent.
   */
  finish(id: string, otherPrs: number) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task || task.status !== "in_review" || otherPrs > 0) return undefined
      if (this.below(key).some((t) => t.status !== "completed")) return undefined
      task.status = "completed"
      task.updatedAt = Date.now()
      await this.save()
      return task
    })
  }

  archive(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalizeTaskId(id)
      const task = this.tasks.find((t) => t.id === key)
      if (!task) throw new Error(`unknown task "${key}"`)
      if (!canArchive(this.tasks, task)) throw new Error(`task "${key}" can only be archived when it is a root task and it and all its subtasks are completed`)
      const gone = [task, ...this.below(key)]
      for (const item of gone) item.archived = true
      await this.save()
      return gone.length
    })
  }

  clear() {
    return this.exclusive(async () => {
      await this.refresh()
      const count = this.tasks.length
      this.tasks = []
      await this.save()
      return count
    })
  }

  private save() {
    return this.persist(this.tasks)
  }
}
