import type { Weight } from "./queue.js"

/** What the scheduler needs to know of a job. */
export type SchedJob = {
  id: string
  weight: Weight
  state: "queued" | "running"
  startedAt: number | null
  peakMb: number
}

/** The machine and the settings, as plain values, so the decision can be tested without a machine. */
export type SchedEnv = {
  /** Total cost of the jobs that may run at once. */
  capacity: number
  cost(weight: Weight): number
  /** What a job of this weight may use at most. */
  budgetMb(weight: Weight): number
  /** What must be free for a job of this weight to start. */
  minFreeMb(weight: Weight): number
  /** The least a measured job keeps reserved, so a job that looks tiny for a moment does not free its whole budget. */
  minReserveMb: number
  freeMb: number
  /** All running jobs together may hold at most this much. Undefined when the machine's memory is not known. */
  totalBudgetMb: number | undefined
  now: number
  /**
   * A job that cannot start yet lets smaller ones past it for this long. Then nothing else starts until it does, so a
   * heavy job is not held back for ever by lights that keep arriving. 0 means strict order.
   */
  starveMs: number
  /** Since when each job has been first in line without room (set by the queue from `blocked`). */
  blockedSince: ReadonlyMap<string, number>
}

/** A job that has run this long has shown what it uses, so its reservation can shrink toward it. */
export const MEASURE_AFTER_MS = 15_000
/** The headroom a measured job keeps over its peak. */
export const PEAK_HEADROOM = 1.5
/** The least a measured job keeps reserved, as a share of the machine's RAM (512 MB on a 16 GB machine). */
export const MIN_RESERVE_PERCENT = 3.125
export const minReserveMb = (totalMb: number) => Math.round((totalMb * MIN_RESERVE_PERCENT) / 100)

/**
 * The memory a running job holds back from the others: its whole budget while nothing is known, then its peak with
 * headroom (never more than the budget, never less than a floor that is a share of the RAM). That is what lets a heavy command that turns out to use
 * little share the machine, while the kernel limit and the free-memory check still guard the host.
 */
export function reserveMb(job: SchedJob, env: Pick<SchedEnv, "budgetMb" | "now" | "minReserveMb">) {
  const budget = env.budgetMb(job.weight)
  if (job.startedAt === null || env.now - job.startedAt < MEASURE_AFTER_MS || job.peakMb <= 0) return budget
  return Math.min(budget, Math.max(Math.ceil(job.peakMb * PEAK_HEADROOM), env.minReserveMb))
}

/** Whether the job could start right now next to the running ones. */
export function fits(job: SchedJob, running: SchedJob[], env: SchedEnv) {
  if (env.freeMb < env.minFreeMb(job.weight)) return false
  // Watchers take no slot and hold no reservation: they only wait and check.
  if (job.weight === "watch") return true
  const counted = running.filter((r) => r.weight !== "watch")
  if (counted.reduce((sum, r) => sum + Math.min(env.cost(r.weight), env.capacity), 0) + Math.min(env.cost(job.weight), env.capacity) > env.capacity) return false
  // Alone it always runs: the kernel limit and the budget keep it in bounds, and waiting would be for nothing.
  if (counted.length === 0 || env.totalBudgetMb === undefined) return true
  return counted.reduce((sum, r) => sum + reserveMb(r, env), 0) + env.budgetMb(job.weight) <= env.totalBudgetMb
}

/**
 * The next job to start, in queue order, or none. A job that does not fit does not stop the ones behind it: the first
 * that fits goes, so a light command runs beside a heavy one instead of waiting for it. The job passed over is `blocked`;
 * once it has been first in line for `starveMs`, nothing goes past it any more, and the running jobs drain until it fits.
 * Watchers go first and never wait behind anything.
 */
export function pickNext(jobs: SchedJob[], env: SchedEnv): { start?: SchedJob; blocked?: SchedJob } {
  const running = jobs.filter((j) => j.state === "running")
  const watcher = jobs.find((j) => j.state === "queued" && j.weight === "watch" && fits(j, running, env))
  if (watcher) return { start: watcher }
  let blocked: SchedJob | undefined
  for (const job of jobs) {
    if (job.state !== "queued" || job.weight === "watch") continue
    if (fits(job, running, env)) {
      if (!blocked) return { start: job }
      const since = env.blockedSince.get(blocked.id) ?? env.now
      return env.now - since >= env.starveMs ? { blocked } : { start: job, blocked }
    }
    blocked ??= job
  }
  return { blocked }
}
