import { TASK_STATUSES, type Task, type TaskStatusID } from "./tasks.js"

export type RoadmapRow = { task: Task; depth: number; prefix: string; archived: boolean }

export const taskUrgency = (task: Task) => TASK_STATUSES.find((s) => s.id === task.status)?.urgency ?? 1

const ROOT_ORDER: TaskStatusID[] = ["working", "blocked", "pending", "in_review", "completed"]
const rootRank = (task: Task) => ROOT_ORDER.indexOf(task.status)

export const buildRoadmap = (everything: Task[]): RoadmapRow[] => [
  ...buildSection(everything.filter((t) => !t.archived), false),
  ...buildSection(everything.filter((t) => t.archived), true),
]

const buildSection = (all: Task[], archived: boolean): RoadmapRow[] => {
  const known = new Set(all.map((t) => t.id))
  const order = (a: Task, b: Task) => taskUrgency(a) - taskUrgency(b) || a.createdAt - b.createdAt
  const rootOrder = (a: Task, b: Task) => rootRank(a) - rootRank(b) || a.createdAt - b.createdAt
  const rows: RoadmapRow[] = []
  const walk = (parent: string | null, trail: boolean[]) => {
    const kids = all.filter((t) => (parent === null ? !t.parent || !known.has(t.parent) : t.parent === parent)).toSorted(parent === null ? rootOrder : order)
    kids.forEach((task, index) => {
      const last = index === kids.length - 1
      const prefix =
        trail.length === 0 ? "" : trail.slice(1).map((more) => (more ? "│  " : "   ")).join("") + (last ? "└─ " : "├─ ")
      rows.push({ task, depth: trail.length, prefix, archived })
      walk(task.id, [...trail, !last])
    })
  }
  walk(null, [])
  return rows
}
