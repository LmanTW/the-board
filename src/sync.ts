import { isActive, type AgentInfo } from "./agents.js"
import { NO_ACCOUNT, type ProjectAccount } from "./view/project-accounts.js"
import type { Snapshot } from "./board.js"
import type { JobInfo, Recent } from "./queue.js"

/**
 * The board cut into the pieces that change on their own. The web board asks for them with `sync`, says which version
 * of each it already holds (a short hash), and gets back only the pieces that differ, and only the ones the tab on screen
 * reads. A reload that changes nothing costs a few hundred bytes instead of the whole board.
 */
export const PARTS = ["states", "entries", "tasks", "questions", "agents", "jobs", "recent", "usage", "counts", "account"] as const
export type Part = (typeof PARTS)[number]

/** What the tab labels show. The server counts them, so a tab that is not on screen need not be loaded for its badge. */
export type Counts = { prs: number; questions: number; roadmap: number; agents: number }
export type Usage = Pick<Snapshot["queue"], "capacity" | "used" | "freeMemoryMb" | "memPercent" | "cpuPercent">

/** A waiting or running command, with what the board draws of it. The command line and folder stay on the server. */
export type JobRow = Pick<JobInfo, "id" | "description" | "weight" | "sessionID" | "state" | "queuedAt" | "startedAt" | "restored" | "paused"> & {
  agent?: string | null
}
/** A finished command, with what the board draws of it. */
export type RecentRow = Pick<Recent, "id" | "description" | "weight" | "exitCode" | "timedOut" | "cancelled" | "finishedAt" | "peakMb" | "overBudget" | "sessionID"> & {
  agent?: string | null
}

export type Parts = {
  states: Snapshot["states"]
  entries: Snapshot["entries"]
  tasks: Snapshot["tasks"]
  questions: Snapshot["questions"]
  agents: Snapshot["agents"]
  jobs: JobRow[]
  recent: RecentRow[]
  /** The load figures. They change on every reading, so they are a part of their own and the big parts stay still. */
  usage: Usage
  counts: Counts
  /** The project's git account. Changes only when someone adds, removes or switches one. */
  account: ProjectAccount
}

export const countsOf = (snapshot: Pick<Snapshot, "entries" | "questions" | "tasks" | "agents">): Counts => ({
  prs: snapshot.entries.length,
  questions: snapshot.questions.filter((q) => q.status === "pending").length,
  roadmap: snapshot.tasks.filter((t) => !t.archived).length,
  agents: snapshot.agents.filter(isActive).length,
})

const usageOf = (queue: Snapshot["queue"]): Usage => ({
  capacity: queue.capacity,
  used: queue.used,
  freeMemoryMb: queue.freeMemoryMb,
  memPercent: queue.memPercent,
  cpuPercent: queue.cpuPercent,
})

export const toJobRow = (job: JobRow): JobRow => ({
  id: job.id,
  description: job.description,
  weight: job.weight,
  sessionID: job.sessionID,
  state: job.state,
  queuedAt: job.queuedAt,
  startedAt: job.startedAt,
  restored: job.restored,
  paused: job.paused,
  agent: job.agent ?? null,
})

export const toRecentRow = (row: RecentRow): RecentRow => ({
  id: row.id,
  description: row.description,
  weight: row.weight,
  exitCode: row.exitCode,
  timedOut: row.timedOut,
  cancelled: row.cancelled,
  finishedAt: row.finishedAt,
  peakMb: row.peakMb,
  overBudget: row.overBudget,
  sessionID: row.sessionID,
  agent: row.agent ?? null,
})

/**
 * An agent as it goes over the wire. While it works, "when it was last active" is now and changes with every reading, but the
 * board never shows it then ("working now", "running a command"), so it is left out and the agent stays the same from one
 * reading to the next.
 */
export const toAgentRow = (agent: AgentInfo): AgentInfo => (isActive(agent) ? { ...agent, lastActive: null } : agent)

export function splitSnapshot(snapshot: Snapshot): Parts {
  return {
    states: snapshot.states,
    entries: snapshot.entries,
    tasks: snapshot.tasks,
    questions: snapshot.questions,
    agents: snapshot.agents.map(toAgentRow),
    jobs: snapshot.queue.jobs.map(toJobRow),
    recent: snapshot.queue.recent.map(toRecentRow),
    usage: usageOf(snapshot.queue),
    counts: countsOf(snapshot),
    account: snapshot.account ?? NO_ACCOUNT,
  }
}

/** The snapshot with the given parts replaced. A part that is not given stays as it was. */
export function mergeParts(base: Snapshot, parts: Partial<Parts>): Snapshot {
  return {
    states: parts.states ?? base.states,
    entries: parts.entries ?? base.entries,
    tasks: parts.tasks ?? base.tasks,
    questions: parts.questions ?? base.questions,
    agents: parts.agents ?? base.agents,
    queue: {
      ...(parts.usage ?? usageOf(base.queue)),
      jobs: parts.jobs ?? base.queue.jobs,
      recent: parts.recent ?? base.queue.recent,
    },
    counts: parts.counts ?? base.counts,
    account: parts.account ?? base.account,
  }
}

/** What every tab needs: the queue panel is under all of them, the labels show the counts, and questions are answered from anywhere. */
const ALWAYS: Part[] = ["states", "questions", "jobs", "recent", "usage", "counts", "account"]

/**
 * What a tab reads besides that. Entries and tasks go together because their menus lead into each other (a PR to its task, a
 * task to its PRs); the agents, the one part that changes while anyone works, are only fetched where they are shown.
 */
const BY_TAB: Record<string, Part[]> = {
  prs: ["entries", "tasks"],
  roadmap: ["tasks", "entries"],
  agents: ["agents", "entries", "tasks"],
  questions: [],
}

/** The parts the given tab reads. A tab that is not known gets the PRs tab's. */
export const tabParts = (tab: string | undefined): Part[] => [...ALWAYS, ...(BY_TAB[tab ?? "prs"] ?? BY_TAB.prs!)]
