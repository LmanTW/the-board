import type { AgentInfo } from "./agents"
import type { Counts, JobRow, RecentRow } from "./sync"
import type { ProjectAccount } from "./view/project-accounts"
import type { Question } from "./questions"
import type { Entry } from "./store"
import type { Task } from "./tasks"

export type Snapshot = {
  states: { id: string; label: string; description: string; urgency: number; terminal: boolean }[]
  entries: Entry[]
  tasks: Task[]
  questions: Question[]
  agents: AgentInfo[]
  queue: {
    capacity: number
    used: number
    freeMemoryMb: number
    memPercent: number
    cpuPercent: number
    jobs: JobRow[]
    recent: RecentRow[]
  }
  /** The git account this project signs in with, and the others on its host. Left out where it is not known (the TUI's whole-board list). */
  account?: ProjectAccount
  /**
   * What the tab labels show, counted where the whole board is known. Left out by a source that sends the whole board (the
   * TUI), and then the view counts the lists itself. A web board that loads only the open tab's parts needs it.
   */
  counts?: Counts
}

export const emptySnapshot: Snapshot = {
  states: [],
  entries: [],
  tasks: [],
  questions: [],
  agents: [],
  queue: { capacity: 0, used: 0, freeMemoryMb: 0, memPercent: 0, cpuPercent: 0, jobs: [], recent: [] },
}

const keyOf = (item: unknown, index: number) => {
  const value = item as { id?: unknown; url?: unknown; sessionID?: unknown } | null
  return String(value?.id ?? value?.url ?? value?.sessionID ?? index)
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/**
 * The next snapshot, with the objects of the previous one wherever the data is the same. The board reloads every few
 * seconds and the view rebuilds whatever it reads from a new object, so a project with hundreds of tasks stalled the page
 * each time even when nothing had changed. A part, or an item of a list, that did not change keeps its identity.
 */
export function shareStructure(previous: Snapshot, next: Snapshot): Snapshot {
  const out: Record<string, unknown> = { ...next }
  for (const key of Object.keys(next) as (keyof Snapshot)[]) {
    const before = previous[key] as unknown
    const after = next[key] as unknown
    if (same(before, after)) {
      out[key] = before
      continue
    }
    if (!Array.isArray(before) || !Array.isArray(after)) continue
    const old = new Map(before.map((item, index) => [keyOf(item, index), item]))
    const items = after.map((item, index) => {
      const match = old.get(keyOf(item, index))
      return match !== undefined && same(match, item) ? match : item
    })
    out[key] = items.length === before.length && items.every((item, index) => item === before[index]) ? before : items
  }
  return out as Snapshot
}
