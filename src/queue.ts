import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createJail, readJail, removeJail, sweepJails } from "./cgroup.js"
import { fence, formatWake } from "./format.js"
import { minReserveMb, pickNext } from "./schedule.js"
import { adviseWeight, commandKey, learnFrom, type Advice, type Learned } from "./advice.js"
import { bootId, freeMemoryMb, isAlive, lastCheck, readExit, readProc, readTail, replaceFile, sessionUsage, systemUsage, totalMemoryMb } from "./proc.js"
import { closeJob, hitLimit, jobUsage, startJob, suspendJob, terminateJob, WINDOWS } from "./windows.js"

export { fence, formatWake, freeMemoryMb, systemUsage }

export type Weight = "light" | "heavy" | "watch"

export type QueueOptions = {
  /** Total cost of the jobs that run at once. With the default costs: a heavy job and two light ones, or five light ones. */
  capacity: number
  lightCost: number
  heavyCost: number
  watchCost: number
  /** Free memory a job needs before it starts, as a percentage of the machine's RAM. */
  minFreePercent: Record<Weight, number>
  /** Memory a job's processes may use, as a percentage of the machine's RAM. */
  budgetPercent: Record<Weight, number>
  /** An absolute limit in MB for a weight, instead of its percentage. */
  minFreeMb: Partial<Record<Weight, number>>
  budgetMb: Partial<Record<Weight, number>>
  /**
   * Run every job in a cgroup of its own with a memory limit the kernel enforces, so a program that allocates fast cannot
   * take the host out of memory between two polls. Falls back to the polling alone where cgroups cannot be written.
   */
  hardLimit: boolean
  /** The kernel's limit is the job's budget times this, so the poll catches ordinary overuse first with its clear message. */
  hardLimitFactor: number
  /** All jobs together may hold at most this share of the machine's RAM. */
  totalBudgetPercent: number
  /**
   * A job that has no room yet lets the ones behind it start first, as long as they fit. Once it has been first in line for
   * this many seconds, nothing starts before it, so it is not held back for ever. 0 keeps strict order.
   */
  starveSec: number
  defaultTimeoutSec: number
  maxTimeoutSec: number
  maxWaitSec: number
  maxLogMb: number
  /** Messages for a session that arrive within this many milliseconds of each other are sent as one prompt. */
  batchMs: number
  logDir: string
}

export const DEFAULTS: QueueOptions = {
  capacity: 5,
  lightCost: 1,
  heavyCost: 3,
  watchCost: 0,
  // On a 16 GB machine these are 1 GB and 6 GB free, and 2 GB and 12 GB of budget.
  minFreePercent: { light: 6.25, heavy: 37.5, watch: 6.25 },
  budgetPercent: { light: 12.5, heavy: 75, watch: 12.5 },
  minFreeMb: {},
  budgetMb: {},
  hardLimit: true,
  hardLimitFactor: 1.25,
  totalBudgetPercent: 85,
  starveSec: 90,
  defaultTimeoutSec: 1800,
  maxTimeoutSec: 7200,
  maxWaitSec: 3600,
  maxLogMb: 512,
  batchMs: 3000,
  logDir: join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "command-queue"),
}

export type JobInfo = {
  id: string
  command: string
  description: string
  weight: Weight
  cwd: string
  sessionID: string
  state: "queued" | "running"
  queuedAt: number
  startedAt: number | null
  attempts: number
  restored: boolean
  paused: boolean
  peakMb: number
  budgetMb: number
  /** The name of the agent whose session queued it. Filled in when the board is read, never stored. */
  agent?: string | null
}

export type JobResult = {
  id: string
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  outputLimit: boolean
  overBudget: boolean
  /** Set when the kernel killed the job at its hard memory limit (MB), not the poll. */
  hardLimitMb?: number
  weight: Weight
  peakMb: number
  budgetMb: number
  lost: boolean
  /** The weight this command should be given next time, from what it used. Only for a command that succeeded. */
  advice?: Advice
  restored: boolean
  waitedMs: number
  ranMs: number
  logFile: string
  tail: string
}

export type Recent = {
  id: string
  description: string
  weight: Weight
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  ranMs: number
  logFile: string
  finishedAt: number
  peakMb: number
  overBudget: boolean
  projectID?: string
  sessionID?: string
  /** The name of the agent whose session queued it. Filled in when the board is read, never stored. */
  agent?: string | null
}

export type Wake = (sessionID: string, text: string) => Promise<void>

export type JobTag = { kind: string; url: string; watch?: string }

export type Finisher = (
  job: { id: string; tag: JobTag; cwd: string; sessionID: string; projectID: string },
  result: JobResult,
) => void | string | null | Promise<void | string | null>

export type RunInput = {
  tag?: JobTag
  command: string
  wrapped: string
  description: string
  weight: Weight
  cwd: string
  sessionID: string
  projectID: string
  timeoutSec?: number
  pauseAfterSec?: number
}

type Persisted = Omit<JobInfo, "budgetMb" | "paused"> & {
  paused?: boolean
  pauseAfterMs?: number
  activeSince?: number | null
  tag?: JobTag
  projectID: string
  wrapped: string
  timeoutMs: number
  pid: number | null
  pidStart: string | null
  logFile: string
  exitFile: string
  /** The job's cgroup, when it has one (see `hardLimit`). On Windows the name of its job object. */
  jail?: string
  hardMb?: number
}

type Undelivered = {
  id: string
  projectID: string
  sessionID: string
  text: string
  /** Not saved to disk: its owner sends it again after a restart. */
  transient?: boolean
  /** Runs once the message has been delivered. */
  done?: () => void | Promise<void>
  /** When it was queued. A message nobody can receive is dropped after `STALE_MS`. */
  at?: number
}
type Reason = "timeout" | "cancel" | "output" | "budget"

const RECENT_LIMIT = 50
const LEARNED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
const LEARNED_MAX = 300
const MAX_ATTEMPTS = 2
const KILL_GRACE_MS = 5000
const FLUSH_EVERY_MS = 15_000
// A message for a project with no plugin instance (the project was renamed, its folder moved or deleted) can never be
// sent, and nothing else would ever remove it.
const STALE_MS = 24 * 60 * 60 * 1000
const LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000
// $1 the command, $2 its log, $3 where the exit code goes, $4 the jail (empty without one).
const RUN_SCRIPT = String.raw`bash -c 'if [ -n "$4" ]; then echo $$ >"$4/cgroup.procs" 2>/dev/null; fi; echo 800 >/proc/self/oom_score_adj 2>/dev/null; exec bash -c "$1"' _ "$1" "$2" "$3" "$4" >>"$2" 2>&1 </dev/null; echo $? >"$3"`
const NIX_PATHS = [join(homedir(), ".nix-profile", "bin"), "/nix/var/nix/profiles/default/bin"]

// The server may evaluate this module once per project, and again on every reload. What decides whether a queue can be
// reused is the code it runs, not which copy of the class created it: a queue of identical code is shared, so no
// project loses its wake-up hook to another project's copy of the module.
export const SOURCE_ID = (() => {
  try {
    const hash = createHash("sha1")
    for (const name of ["queue.ts", "format.ts", "proc.ts", "windows.ts"]) hash.update(readFileSync(fileURLToPath(new URL(name, import.meta.url))))
    return hash.digest("hex")
  } catch {
    return `unknown-${Math.random()}`
  }
})()

// The lock is removed when this process ends, if it is still ours. A lock a crash leaves behind is found by its pid.
const releasing = new Set<string>()
function releaseAtExit(file: string, mine: string) {
  if (releasing.has(file)) return
  releasing.add(file)
  process.on("exit", () => {
    try {
      if (readFileSync(file, "utf8") === mine) rmSync(file, { force: true })
    } catch {}
  })
}

/** The RAM assumed where the machine's own figure cannot be read either from /proc/meminfo or from the system. */
export const UNKNOWN_RAM_MB = 16384

/** What a weight may use and needs free, in MB: an absolute option wins, else its percentage of the machine's RAM. */
export function memoryLimit(
  options: Pick<QueueOptions, "minFreePercent" | "budgetPercent" | "minFreeMb" | "budgetMb">,
  kind: "minFree" | "budget",
  weight: Weight,
  totalMb = totalMemoryMb() ?? UNKNOWN_RAM_MB,
) {
  const absolute = kind === "minFree" ? options.minFreeMb[weight] : options.budgetMb[weight]
  if (absolute !== undefined) return absolute
  const percent = kind === "minFree" ? options.minFreePercent[weight] : options.budgetPercent[weight]
  return Math.round((totalMb * percent) / 100)
}

const scriptFile = (job: { logFile: string }) => job.logFile.replace(/\.log$/, ".sh")

export function quote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export function loopScript(command: string, intervalSec: number) {
  const interval = Math.max(1, Math.round(intervalSec))
  return `while true; do echo "--- check at $(date +%T) ---"; (\n${command}\n); rc=$?; [ $rc -eq 1 ] || exit $rc; sleep ${interval}; done`
}

export class CommandQueue {
  readonly sourceId = SOURCE_ID
  options: QueueOptions
  listeners = new Set<() => void>()
  private jobs: Persisted[] = []
  private recent: Recent[] = []
  private undelivered: Undelivered[] = []
  /** What earlier runs of a command taught about its weight, by command (see advice.ts). Kept for a month, at most 300. */
  private learned = new Map<string, Learned>()
  /**
   * The hooks that send a message to a session, by project. A project can have several plugin instances at once (its main
   * folder and each worktree are separate locations of one project), so there is a list: the newest is used, and when an
   * instance goes away only its own hook leaves, so the project keeps the others.
   */
  private wakers = new Map<string, Wake[]>()
  private killed = new Map<string, Reason>()
  /** Since when each waiting job has been first in line without room, for the scheduler's fairness limit. */
  private blockedSince = new Map<string, number>()
  private inflight = new Set<string>()
  private finishers = new Map<string, Finisher>()
  private counter = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private lastFlush = 0
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  // Two OpenCode servers on one machine share `logDir`. Only the one that holds `queue.lock` runs jobs and writes the
  // state file (two writers reused each other's job ids and overwrote each other's jobs). The other only mirrors it
  // and takes over when the owner is gone.
  private owner = false
  private ownerPid: number | null = null
  private lastRefresh = 0

  constructor(options: Partial<QueueOptions> = {}) {
    this.options = { ...DEFAULTS, ...options, minFreeMb: { ...DEFAULTS.minFreeMb, ...options.minFreeMb },
      budgetMb: { ...DEFAULTS.budgetMb, ...options.budgetMb },
      minFreePercent: { ...DEFAULTS.minFreePercent, ...options.minFreePercent },
      budgetPercent: { ...DEFAULTS.budgetPercent, ...options.budgetPercent },
    }
    this.load()
    this.ensureTimer()
  }

  /** True when another OpenCode server runs this queue and this process only shows it. */
  get standby() {
    return !this.owner
  }

  private get lockFile() {
    return join(this.options.logDir, "queue.lock")
  }

  private standbyError() {
    return new Error(
      `The command queue is run by another OpenCode server (pid ${this.ownerPid ?? "unknown"}) that shares ${this.options.logDir}, and this server only shows it. Run the command from that server, or stop one of the two servers.`,
    )
  }

  // Takes the lock if nobody alive holds it. A lock of this process counts as ours: a reloaded plugin makes a new queue.
  private acquire() {
    const mine = JSON.stringify({ pid: process.pid, start: readProc(process.pid)?.start ?? null })
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        writeFileSync(this.lockFile, mine, { flag: "wx" })
        releaseAtExit(this.lockFile, mine)
        return true
      } catch (error) {
        // A folder that cannot hold a lock must not stop the queue: it runs as it did before there was a lock.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") return true
      }
      let raw = ""
      let holder: { pid?: number; start?: string | null } = {}
      try {
        raw = readFileSync(this.lockFile, "utf8")
        holder = JSON.parse(raw)
      } catch {}
      if (holder.pid === process.pid) return true
      if (typeof holder.pid === "number" && isAlive({ pid: holder.pid, pidStart: holder.start ?? null })) {
        this.ownerPid = holder.pid
        return false
      }
      try {
        if (readFileSync(this.lockFile, "utf8") === raw) rmSync(this.lockFile, { force: true })
      } catch {}
    }
    return false
  }

  // Becomes the owner when the lock is free: what the other server left on disk is now ours to run.
  private promote() {
    if (this.owner) return true
    if (!this.acquire()) return false
    this.owner = true
    this.ownerPid = null
    this.read(true)
    this.prune()
    this.note("owner", `pid ${process.pid} runs the command queue`)
    this.ensureTimer()
    this.scheduleFlush()
    this.emit()
    return true
  }

  // A server that does not own the queue shows what the owner saved, at most every few seconds.
  private refresh() {
    const now = Date.now()
    if (now - this.lastRefresh < 3000) return
    this.lastRefresh = now
    this.read(false)
    this.emit()
  }

  /** Takes over what projects have registered with the queue this one replaces, so none of them loses it. */
  adopt(previous: CommandQueue | undefined) {
    const old = previous as unknown as { wakers?: Map<string, Wake | Wake[]>; finishers?: Map<string, Finisher>; listeners?: Set<() => void> } | undefined
    // A queue of an older version held one hook per project; this one holds a list.
    for (const [project, held] of old?.wakers ?? []) {
      const list = this.wakers.get(project) ?? []
      for (const wake of Array.isArray(held) ? held : [held]) if (!list.includes(wake)) list.unshift(wake)
      this.wakers.set(project, list)
    }
    for (const [project, finish] of old?.finishers ?? []) if (!this.finishers.has(project)) this.finishers.set(project, finish)
    for (const listener of old?.listeners ?? []) this.listeners.add(listener)
    this.flush()
  }

  configure(options: Partial<QueueOptions>) {
    this.options = { ...this.options, ...options, minFreeMb: { ...this.options.minFreeMb, ...options.minFreeMb },
      budgetMb: { ...this.options.budgetMb, ...options.budgetMb },
      minFreePercent: { ...this.options.minFreePercent, ...options.minFreePercent },
      budgetPercent: { ...this.options.budgetPercent, ...options.budgetPercent },
    }
  }

  private get stateFile() {
    return join(this.options.logDir, "state.json")
  }

  private load() {
    mkdirSync(this.options.logDir, { recursive: true })
    if (this.promote()) return
    this.lastRefresh = 0
    this.refresh()
  }

  // The owner takes everything, including the wake-ups that wait; a server that only shows the queue takes the jobs.
  private read(own: boolean) {
    try {
      const state = JSON.parse(readFileSync(this.stateFile, "utf8"))
      this.counter = state.counter ?? 0
      this.jobs = (state.jobs ?? []).map((job: Persisted) => ({ ...job, peakMb: job.peakMb ?? 0, restored: true }))
      this.recent = (state.recent ?? []).map((r: Recent) => ({ ...r, peakMb: r.peakMb ?? 0, overBudget: r.overBudget ?? false }))
      this.learned = new Map(Array.isArray(state.learned) ? state.learned : [])
      if (!own) return
      const finished = new Map<string, number>((state.recent ?? []).map((r: Recent) => [r.id, r.finishedAt]))
      const saved: Undelivered[] = (state.undelivered ?? []).map((u: Undelivered) => ({ ...u, at: u.at ?? finished.get(u.id) ?? Date.now() }))
      // What this server queued while it only showed the queue is kept next to what the owner left.
      this.undelivered = [...saved, ...this.undelivered.filter((u) => !saved.some((s) => s.id === u.id))]
      if (state.boot && state.boot !== bootId()) this.afterReboot()
    } catch {}
  }

  private afterReboot() {
    for (const job of this.jobs) {
      if (job.state !== "running") continue
      job.pid = null
      job.pidStart = null
      job.attempts = MAX_ATTEMPTS
    }
  }

  private prune() {
    sweepJails(new Set(this.jobs.flatMap((j) => (j.jail ? [j.jail] : []))))
    try {
      const keep = new Set(this.jobs.flatMap((j) => [j.logFile, j.exitFile]))
      for (const r of this.recent) keep.add(r.logFile)
      const cutoff = Date.now() - LOG_KEEP_MS
      for (const name of readdirSync(this.options.logDir)) {
        if (name === "state.json" || name === "queue.lock") continue
        const file = join(this.options.logDir, name)
        if (!keep.has(file) && statSync(file).mtimeMs < cutoff) rmSync(file, { force: true })
      }
    } catch {}
  }

  private learn(key: string, taught: Learned) {
    this.learned.delete(key)
    this.learned.set(key, taught)
    const cutoff = Date.now() - LEARNED_KEEP_MS
    for (const [other, item] of this.learned) if (item.at < cutoff) this.learned.delete(other)
    while (this.learned.size > LEARNED_MAX) this.learned.delete(this.learned.keys().next().value!)
  }

  /** What an earlier run of this command (same project, folder and command line) says its weight should be. */
  learnedWeight(projectID: string, command: string, cwd: string): Learned | undefined {
    if (!this.owner) this.refresh()
    const item = this.learned.get(commandKey(projectID, command, cwd))
    return item && Date.now() - item.at < LEARNED_KEEP_MS ? item : undefined
  }

  private save() {
    if (!this.owner) return
    const tmp = `${this.stateFile}.tmp`
    writeFileSync(
      tmp,
      JSON.stringify({ boot: bootId(), counter: this.counter, jobs: this.jobs, recent: this.recent, learned: [...this.learned], undelivered: this.undelivered.filter((u) => !u.transient) }),
    )
    replaceFile(tmp, this.stateFile)
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.listeners.clear()
    this.wakers.clear()
    this.finishers.clear()
  }

  private emit() {
    this.listeners.forEach((fn) => fn())
  }

  attach(projectID: string, wake: Wake) {
    this.wakers.set(projectID, [...(this.wakers.get(projectID) ?? []), wake])
    this.flush()
    this.ensureTimer()
    this.emit()
    return () => {
      const rest = (this.wakers.get(projectID) ?? []).filter((other) => other !== wake)
      if (rest.length > 0) this.wakers.set(projectID, rest)
      else this.wakers.delete(projectID)
    }
  }

  snapshot(projectID?: string) {
    if (!this.owner) this.refresh()
    const mine = <T extends { projectID?: string }>(item: T) => projectID === undefined || item.projectID === projectID
    return {
      capacity: this.options.capacity,
      used: this.usedCost(),
      freeMemoryMb: freeMemoryMb(),
      ...systemUsage(),
      recent: this.recent.filter(mine),
      jobs: this.jobs.filter(mine).map(
        (j): JobInfo => ({
          id: j.id,
          command: j.command,
          description: j.description,
          weight: j.weight,
          cwd: j.cwd,
          sessionID: j.sessionID,
          state: j.state,
          queuedAt: j.queuedAt,
          startedAt: j.startedAt,
          attempts: j.attempts,
          restored: j.restored,
          paused: j.paused === true,
          peakMb: j.peakMb,
          budgetMb: this.budget(j.weight),
        }),
      ),
    }
  }

  details(projectID: string, sessionID?: string) {
    if (!this.owner) this.refresh()
    const now = Date.now()
    return {
      jobs: this.jobs
        .filter((j) => j.projectID === projectID && (sessionID === undefined || j.sessionID === sessionID))
        .map((j) => ({
          id: j.id,
          state: j.state,
          weight: j.weight,
          description: j.description,
          cwd: j.cwd,
          pausable: j.pauseAfterMs !== undefined,
          paused: j.paused === true,
          elapsedSec: Math.round((now - (j.startedAt ?? j.queuedAt)) / 1000),
          timeoutLeftSec:
            j.startedAt === null
              ? null
              : j.pauseAfterMs !== undefined
                ? Math.max(0, Math.round(((j.activeSince ?? j.startedAt) + j.pauseAfterMs - now) / 1000))
                : Math.max(0, Math.round((j.startedAt + j.timeoutMs - now) / 1000)),
        })),
      recent: this.recent
        .filter((r) => r.projectID === projectID && (sessionID === undefined || r.sessionID === sessionID))
        .slice(0, 5)
        .map((r) => ({
          id: r.id,
          description: r.description,
          exitCode: r.exitCode,
          timedOut: r.timedOut,
          cancelled: r.cancelled,
          agoSec: Math.round((now - r.finishedAt) / 1000),
        })),
    }
  }

  private cost(weight: Weight) {
    const cost =
      weight === "heavy" ? this.options.heavyCost : weight === "watch" ? this.options.watchCost : this.options.lightCost
    return Math.min(cost, this.options.capacity)
  }

  private usedCost() {
    return this.jobs.filter((j) => j.state === "running").reduce((sum, j) => sum + this.cost(j.weight), 0)
  }

  /** Queues a job and returns its id at once. The result is delivered to the session as a message when it finishes. */
  runInBackground(input: RunInput) {
    if (!this.promote()) throw this.standbyError()
    const id = `q${++this.counter}`
    const logFile = join(this.options.logDir, `${Date.now()}-${id}.log`)
    const job: Persisted = {
      id,
      command: input.command,
      wrapped: input.wrapped,
      description: input.description,
      weight: input.weight,
      cwd: input.cwd,
      sessionID: input.sessionID,
      projectID: input.projectID,
      state: "queued",
      queuedAt: Date.now(),
      startedAt: null,
      attempts: 0,
      restored: false,
      tag: input.tag,
      peakMb: 0,
      timeoutMs: Math.min(input.timeoutSec ?? this.options.defaultTimeoutSec, this.options.maxTimeoutSec) * 1000,
      pauseAfterMs: input.pauseAfterSec === undefined ? undefined : Math.max(1, input.pauseAfterSec) * 1000,
      activeSince: null,
      paused: false,
      pid: null,
      pidStart: null,
      logFile,
      exitFile: logFile.replace(/\.log$/, ".exit"),
    }
    this.jobs.push(job)
    this.save()
    this.emit()
    this.pump()
    this.ensureTimer()
    return id
  }

  onFinish(projectID: string, finish: Finisher) {
    this.finishers.set(projectID, finish)
    return () => {
      if (this.finishers.get(projectID) === finish) this.finishers.delete(projectID)
    }
  }

  retry() {
    this.flush()
  }

  watching(projectID: string) {
    return this.jobs.filter((j) => j.projectID === projectID && j.tag).map((j) => j.tag as JobTag)
  }

  stopTagged(projectID: string, match: (tag: JobTag) => boolean) {
    if (!this.promote()) return 0
    let stopped = 0
    for (const job of [...this.jobs])
      if (job.projectID === projectID && job.tag && match(job.tag) && this.stop(job.id, projectID) !== "unknown") stopped++
    return stopped
  }

  stop(id: string, projectID: string): "dropped" | "killing" | "unknown" {
    if (!this.promote()) throw this.standbyError()
    const job = this.jobs.find((j) => j.id === id && j.projectID === projectID)
    if (!job) return "unknown"
    if (job.state === "queued") {
      this.drop(job, "cancelled while queued")
      return "dropped"
    }
    this.killed.set(job.id, "cancel")
    this.kill(job)
    return "killing"
  }

  private signalGroup(job: Persisted, signal: NodeJS.Signals) {
    if (job.pid === null || !isAlive(job)) return false
    if (WINDOWS) return suspendJob(job.jail, signal === "SIGSTOP")
    try {
      process.kill(-job.pid, signal)
      return true
    } catch {
      return false
    }
  }

  private pause(job: Persisted) {
    if (job.paused || !this.signalGroup(job, "SIGSTOP")) return
    job.paused = true
  }

  activity() {
    if (!this.owner) return 0
    let resumed = 0
    const now = Date.now()
    for (const job of this.jobs) {
      if (!job.paused) continue
      this.signalGroup(job, "SIGCONT")
      job.paused = false
      job.activeSince = now
      resumed++
    }
    if (resumed > 0) {
      this.save()
      this.emit()
    }
    return resumed
  }

  private kill(job: Persisted) {
    const pid = job.pid
    if (pid === null) return
    if (job.paused) {
      this.signalGroup(job, "SIGCONT")
      job.paused = false
    }
    if (WINDOWS) return void terminateJob(job.jail)
    if (isAlive(job)) {
      try {
        process.kill(-pid, "SIGTERM")
      } catch {}
    }
    setTimeout(() => this.reap(pid), KILL_GRACE_MS).unref()
  }

  private reap(pid: number) {
    try {
      process.kill(-pid, "SIGKILL")
    } catch {}
    for (const member of sessionUsage(pid).pids) {
      try {
        process.kill(member, "SIGKILL")
      } catch {}
    }
  }

  private totalBudgetMb() {
    const total = totalMemoryMb()
    return total ? (total * this.options.totalBudgetPercent) / 100 : undefined
  }

  private budget(weight: Weight) {
    return memoryLimit(this.options, "budget", weight)
  }

  /**
   * Starts what fits, in queue order, and lets a job that fits go past one that does not (a light command beside a heavy
   * one). What fits is decided in schedule.ts from the cost slots, the free memory and the memory the running jobs hold.
   */
  private pump() {
    if (!this.owner) return
    for (;;) {
      const now = Date.now()
      const pick = pickNext(this.jobs, {
        capacity: this.options.capacity,
        cost: (weight) => this.cost(weight),
        budgetMb: (weight) => this.budget(weight),
        minFreeMb: (weight) => memoryLimit(this.options, "minFree", weight),
        minReserveMb: minReserveMb(totalMemoryMb() ?? UNKNOWN_RAM_MB),
        freeMb: freeMemoryMb(),
        totalBudgetMb: this.totalBudgetMb(),
        now,
        starveMs: this.options.starveSec * 1000,
        blockedSince: this.blockedSince,
      })
      if (pick.blocked) {
        if (!this.blockedSince.has(pick.blocked.id)) this.blockedSince.set(pick.blocked.id, now)
      }
      for (const id of [...this.blockedSince.keys()]) if (id !== pick.blocked?.id) this.blockedSince.delete(id)
      if (!pick.start) break
      this.start(this.jobs.find((j) => j.id === pick.start!.id)!)
    }
  }

  private start(job: Persisted) {
    mkdirSync(this.options.logDir, { recursive: true })
    rmSync(job.exitFile, { force: true })
    // The job's processes go into their jail, and are the first the kernel picks if the host runs out of memory anyway. The
    // shell around them stays outside, so it still writes the exit code (137) of a job the kernel killed.
    const budget = this.budget(job.weight)
    // Never above what all jobs together may hold: a heavy budget of 75% times 1.25 would be past the whole machine.
    job.hardMb = Math.round(Math.min(budget * Math.max(1, this.options.hardLimitFactor), this.totalBudgetMb() ?? Infinity))
    if (WINDOWS) return this.startOnWindows(job)
    job.jail = this.options.hardLimit ? createJail(job.id, { limitMb: job.hardMb }, this.totalBudgetMb()) : undefined
    if (this.options.hardLimit && !job.jail) this.note("nojail", `no memory jail for ${job.id}: cgroups cannot be written here, so only the poll limits its memory`, 60 * 60_000)
    const child = spawn(
      "nice",
      ["-n", "10", "bash", "-c", RUN_SCRIPT, "_", job.wrapped, job.logFile, job.exitFile, job.jail ?? ""],
      {
        cwd: job.cwd,
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          CI: "1",
          TERM: "dumb",
          PATH: [...NIX_PATHS, process.env.PATH ?? ""].join(":"),
          NIX_CONFIG: [process.env.NIX_CONFIG, "extra-experimental-features = nix-command flakes"].filter(Boolean).join("\n"),
        },
      },
    )
    child.on("error", (error) => {
      appendFileSync(job.logFile, `could not start: ${error.message}\n`)
      writeFileSync(job.exitFile, "127\n")
    })
    child.unref()
    const pid = child.pid ?? null
    this.started(job, pid, pid === null ? null : (readProc(pid)?.start ?? null))
  }

  // Git Bash runs the command. It comes from a file, because a command line changes quotes and has a length limit.
  private startOnWindows(job: Persisted) {
    const path = (file: string) => quote(file.replaceAll("\\", "/"))
    const script = scriptFile(job)
    job.jail = `Local\\the-board-${process.pid}-${job.id}-${Date.now()}`
    let child: { pid: number | null; start: string | null } = { pid: null, start: null }
    try {
      writeFileSync(script, `export CI=1 TERM=dumb\nbash -c ${quote(job.wrapped)} >>${path(job.logFile)} 2>&1 </dev/null\necho $? >${path(job.exitFile)}\n`)
      child = startJob({ name: job.jail, script, cwd: job.cwd, limitMb: this.options.hardLimit ? job.hardMb : undefined })
    } catch (error) {
      appendFileSync(job.logFile, `could not start: ${error instanceof Error ? error.message : String(error)}\n`)
      writeFileSync(job.exitFile, "127\n")
    }
    this.started(job, child.pid, child.start)
  }

  private started(job: Persisted, pid: number | null, pidStart: string | null) {
    job.state = "running"
    job.startedAt = Date.now()
    job.activeSince = job.startedAt
    job.paused = false
    job.attempts += 1
    job.pid = pid
    job.pidStart = pidStart
    this.save()
    this.emit()
  }

  private complete(job: Persisted, exitCode: number | null, lost = false) {
    this.jobs = this.jobs.filter((j) => j !== job)
    const jail = WINDOWS ? { kills: hitLimit(job.jail, exitCode) ? 1 : 0 } : readJail(job.jail)
    // The kernel killed it at the hard limit, between two polls: the same outcome as the poll killing it over budget.
    const reason = this.killed.get(job.id) ?? (jail.kills > 0 ? ("budget" as const) : undefined)
    const hardKilled = jail.kills > 0 && this.killed.get(job.id) === undefined
    this.killed.delete(job.id)
    if (WINDOWS) {
      closeJob(job.jail)
      rmSync(scriptFile(job), { force: true })
    } else removeJail(job.jail)
    const now = Date.now()
    const startedAt = job.startedAt ?? now
    const result: JobResult = {
      id: job.id,
      exitCode,
      timedOut: reason === "timeout",
      cancelled: reason === "cancel",
      outputLimit: reason === "output",
      overBudget: reason === "budget",
      hardLimitMb: hardKilled ? job.hardMb : undefined,
      weight: job.weight,
      peakMb: Math.max(job.peakMb, hardKilled ? (job.hardMb ?? 0) : 0),
      budgetMb: this.budget(job.weight),
      lost,
      advice: undefined,
      restored: job.restored,
      waitedMs: startedAt - job.queuedAt,
      ranMs: now - startedAt,
      logFile: job.logFile,
      tail: lastCheck(readTail(job.logFile)),
    }
    result.advice = adviseWeight({ ...result, budgets: { light: this.budget("light"), heavy: this.budget("heavy") } })
    const taught = learnFrom(result, now)
    if (taught) this.learn(commandKey(job.projectID, job.command, job.cwd), taught)
    this.recent = [
      {
        id: job.id,
        description: job.description,
        weight: job.weight,
        exitCode,
        timedOut: result.timedOut,
        cancelled: result.cancelled,
        ranMs: result.ranMs,
        logFile: job.logFile,
        finishedAt: now,
        peakMb: result.peakMb,
        overBudget: result.overBudget,
        projectID: job.projectID,
        sessionID: job.sessionID,
      },
      ...this.recent,
    ].filter((r, i, all) => all.slice(0, i).filter((o) => o.projectID === r.projectID).length < RECENT_LIMIT)
    const finish = job.tag ? this.finishers.get(job.projectID) : undefined
    if (job.tag?.kind === "pr-watch" && !finish) {
      // A watch job of the old design (one job per CI, review or merge). The PR watcher reports these things now.
    } else if (finish && job.tag) {
      const tag = job.tag
      const fallback = formatWake(job, result)
      this.save()
      void Promise.resolve()
        .then(() => finish({ id: job.id, tag, cwd: job.cwd, sessionID: job.sessionID, projectID: job.projectID }, result))
        .then((message) => (message === null ? null : message || fallback))
        .catch(() => fallback)
        .then((message) => {
          if (message !== null) this.notify(job, message)
        })
    } else {
      this.notify(job, formatWake(job, result))
    }
    this.emit()
    this.pump()
  }

  private drop(job: Persisted, reason: string) {
    this.jobs = this.jobs.filter((j) => j !== job)
    this.notify(
      job,
      ["# Queued Command Dropped", `Your queued command "${job.description}" (${job.id}) was dropped: ${reason}.`, fence(job.command, "sh")].join("\n\n"),
    )
    this.emit()
  }

  private notify(job: Persisted, text: string) {
    if (this.undelivered.some((u) => u.id === job.id)) return
    this.undelivered.push({ id: job.id, projectID: job.projectID, sessionID: job.sessionID, text, at: Date.now() })
    this.save()
    this.scheduleFlush()
  }

  /**
   * Queues a message for a session and keeps it on disk until it is sent, merged with whatever else waits for that
   * session. For a message nobody else can recreate, such as what happened on a pull request.
   */
  deliver(item: { id: string; projectID: string; sessionID: string; text: string }) {
    if (this.undelivered.some((u) => u.id === item.id)) return
    this.undelivered.push({ ...item, at: Date.now() })
    this.save()
    this.ensureTimer()
    this.scheduleFlush()
  }

  /**
   * Queues a message for a session that is not the result of a job, such as the answer to a question. It is merged
   * with whatever else waits for that session. It is not saved: whoever owns it sends it again after a restart.
   */
  deliverLater(item: { id: string; projectID: string; sessionID: string; text: string; done?: () => void | Promise<void> }) {
    if (this.undelivered.some((u) => u.id === item.id)) return
    this.undelivered.push({ ...item, transient: true, at: Date.now() })
    this.ensureTimer()
    this.scheduleFlush()
  }

  // Messages that arrive within `batchMs` of the first one go to the session as one prompt, not one prompt each.
  private scheduleFlush() {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => this.flush(), this.options.batchMs)
    this.flushTimer.unref?.()
  }

  // Why a wake-up did or did not go out, for `<logDir>/wake.log`. Delivery failures used to leave no trace at all.
  private noted = new Map<string, number>()
  private note(key: string, line: string, everyMs = 0) {
    const now = Date.now()
    if (everyMs && now - (this.noted.get(key) ?? 0) < everyMs) return
    this.noted.set(key, now)
    try {
      const file = join(this.options.logDir, "wake.log")
      if (existsSync(file) && statSync(file).size > 512 * 1024) renameSync(file, `${file}.1`)
      appendFileSync(file, `${new Date().toISOString()} pid=${process.pid} ${line}\n`)
    } catch {}
  }

  private flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.lastFlush = Date.now()
    const groups = new Map<string, Undelivered[]>()
    for (const item of this.undelivered) {
      const key = `${item.projectID}|${item.sessionID}`
      groups.set(key, [...(groups.get(key) ?? []), item])
    }
    for (const [key, items] of groups) {
      const wake = this.wakers.get(items[0].projectID)?.at(-1)
      if (!wake) {
        const stale = items.filter((item) => Date.now() - (item.at ?? Date.now()) > STALE_MS)
        if (stale.length > 0) {
          this.undelivered = this.undelivered.filter((u) => !stale.includes(u))
          this.save()
          this.note(`dropped:${key}`, `dropped ${stale.length} message(s) for session ${items[0].sessionID.slice(4, 12)} (${stale.map((i) => i.id).join(", ")}): project ${items[0].projectID.slice(0, 8)} has had no plugin instance for over a day`)
        }
        if (stale.length === items.length) continue
        this.note(`nowaker:${key}`, `no waker for project ${items[0].projectID.slice(0, 8)}: ${items.length} message(s) wait for session ${items[0].sessionID.slice(4, 12)} (${items.map((i) => i.id).join(", ")})`, 60_000)
        continue
      }
      if (this.inflight.has(key)) continue
      this.inflight.add(key)
      const sent = new Set(items)
      wake(items[0].sessionID, items.map((item) => item.text).join("\n\n---\n\n"))
        .then(async () => {
          this.note(`sent:${key}`, `sent ${items.length} message(s) to session ${items[0].sessionID.slice(4, 12)} (${items.map((i) => i.id).join(", ")})`)
          // Recorded as delivered first, so the same answer is not queued again in between.
          for (const item of items) await Promise.resolve(item.done?.()).catch(() => {})
          this.undelivered = this.undelivered.filter((u) => !sent.has(u))
          this.save()
          if (this.undelivered.some((u) => `${u.projectID}|${u.sessionID}` === key)) this.scheduleFlush()
        })
        .catch((error) =>
          this.note(`failed:${key}`, `could not send ${items.length} message(s) to session ${items[0].sessionID.slice(4, 12)} (${items.map((i) => i.id).join(", ")}): ${error instanceof Error ? error.message : String(error)}`, 60_000),
        )
        .finally(() => this.inflight.delete(key))
    }
  }

  private ensureTimer() {
    if (this.timer || (this.owner && this.jobs.length === 0 && this.undelivered.length === 0)) return
    this.timer = setInterval(() => this.tick(), 1000)
    this.timer.unref?.()
  }

  private tick() {
    const now = Date.now()
    if (!this.owner) {
      if (!this.promote()) {
        this.refresh()
        if (this.undelivered.length > 0 && now - this.lastFlush > FLUSH_EVERY_MS) this.flush()
        return
      }
    }
    let changed = false
    for (const job of [...this.jobs]) {
      if (job.state === "queued") {
        if (now - job.queuedAt > this.options.maxWaitSec * 1000) this.drop(job, `waited more than ${this.options.maxWaitSec}s in the queue`)
        continue
      }
      const code = readExit(job.exitFile)
      if (code !== undefined) {
        this.complete(job, code)
        continue
      }
      if (!isAlive(job)) {
        if (this.killed.has(job.id) || (WINDOWS ? hitLimit(job.jail, null) : readJail(job.jail).kills > 0)) this.complete(job, null)
        else if (job.attempts < MAX_ATTEMPTS) {
          job.state = "queued"
          job.startedAt = null
          job.pid = null
          job.pidStart = null
          job.restored = true
          changed = true
        } else this.complete(job, null, true)
        continue
      }
      if (this.killed.has(job.id) || job.paused) continue
      if (job.pauseAfterMs !== undefined && now > (job.activeSince ?? job.startedAt ?? now) + job.pauseAfterMs) {
        this.pause(job)
        changed = true
        continue
      }
      const usage = WINDOWS ? jobUsage(job.jail) : sessionUsage(job.pid as number)
      if (usage.mb > job.peakMb) {
        job.peakMb = usage.mb
        changed = true
      }
      if (usage.mb > this.budget(job.weight)) {
        this.killed.set(job.id, "budget")
        this.kill(job)
      } else if (job.pauseAfterMs === undefined && job.startedAt !== null && now > job.startedAt + job.timeoutMs) {
        this.killed.set(job.id, "timeout")
        this.kill(job)
      } else if (existsSync(job.logFile) && statSync(job.logFile).size > this.options.maxLogMb * 1024 * 1024) {
        this.killed.set(job.id, "output")
        this.kill(job)
      }
    }
    if (changed) {
      this.save()
      this.emit()
    }
    this.pump()
    if (this.undelivered.length > 0 && now - this.lastFlush > FLUSH_EVERY_MS) this.flush()
    if (this.owner && this.jobs.length === 0 && this.undelivered.length === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}

export function queueSingleton(options: Partial<QueueOptions>) {
  const key = Symbol.for("the-board.command-queue")
  const holder = globalThis as unknown as Record<symbol, CommandQueue | undefined>
  const existing = holder[key]
  if (existing && (existing as { sourceId?: string }).sourceId === SOURCE_ID) {
    existing.configure(options)
    return existing
  }
  const next = new CommandQueue(options)
  next.adopt(existing)
  existing?.dispose?.()
  return (holder[key] = next)
}

export const DEFAULT_ENV_DIR = join(homedir(), "environments")

// Commands of a project run in `<dir>/<project folder name>.nix` when that file exists (see the `nixEnvDir` option).
export function projectEnvFile(canonicalDir: string, dir = DEFAULT_ENV_DIR) {
  const name = basename(canonicalDir)
  const file = join(dir, `${name}.nix`)
  return existsSync(file) ? file : undefined
}
