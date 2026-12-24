import type { JobInfo, Recent } from "./queue"
import type { AgentInfo } from "./agents"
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
    jobs: JobInfo[]
    recent: Recent[]
  }
}

export const emptySnapshot: Snapshot = {
  states: [],
  entries: [],
  tasks: [],
  questions: [],
  agents: [],
  queue: { capacity: 0, used: 0, freeMemoryMb: 0, memPercent: 0, cpuPercent: 0, jobs: [], recent: [] },
}
