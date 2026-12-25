import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * A memory limit the kernel enforces. The queue polls a job's memory once a second, which a program that allocates fast
 * beats: the host runs out of memory between two polls. A job in a cgroup v2 of its own with `memory.max` cannot, because
 * the kernel kills it the moment it crosses the limit, with the rest of its processes (`memory.oom.group`).
 */

const ROOT = "/sys/fs/cgroup"
const NAME = "the-board-queue"
const MB = 1024 * 1024

export type JailLimits = {
  /** What the job's processes may hold, in MB. */
  limitMb: number
  /** Where the jobs' jails are made. Defaults to the cgroup root, then the server's own cgroup. */
  root?: string
}

const own = () => {
  try {
    const line = readFileSync("/proc/self/cgroup", "utf8").split("\n").find((l) => l.startsWith("0::"))
    return line ? join(ROOT, line.slice(3).trim()) : undefined
  } catch {
    return undefined
  }
}

const write = (file: string, value: string | number) => {
  try {
    writeFileSync(file, String(value))
    return true
  } catch {
    return false
  }
}

const bases = new Map<string, string | null>()

/** The folder the jails live in, with the memory controller on for what is made inside it. undefined when this host cannot. */
export function jailBase(totalMb?: number, roots: string[] = [ROOT, own() ?? ""]): string | undefined {
  const key = roots.join("|")
  const known = bases.get(key)
  if (known !== undefined) return known ?? undefined
  for (const root of roots.filter(Boolean)) {
    try {
      if (!existsSync(join(root, "cgroup.controllers"))) continue
      if (!readFileSync(join(root, "cgroup.controllers"), "utf8").split(/\s+/).includes("memory")) continue
      const base = join(root, NAME)
      mkdirSync(base, { recursive: true })
      if (!readFileSync(join(root, "cgroup.subtree_control"), "utf8").split(/\s+/).includes("memory")) write(join(root, "cgroup.subtree_control"), "+memory")
      write(join(base, "cgroup.subtree_control"), "+memory")
      bases.set(key, base)
      return base
    } catch {}
  }
  bases.set(key, null)
  return undefined
}

/** Makes the jail of one job. Returns its folder, or undefined when this host cannot (the job then runs without one). */
export function createJail(id: string, limits: JailLimits, totalMb?: number): string | undefined {
  const base = jailBase(totalMb, limits.root ? [limits.root] : undefined)
  if (!base) return undefined
  // All the jobs together stay below what the host needs for itself. Written every time: the folder may have been found first by a sweep.
  if (totalMb) write(join(base, "memory.max"), Math.round(totalMb) * MB)
  const dir = join(base, id)
  try {
    mkdirSync(dir, { recursive: true })
    // On a real cgroup the file is not there when the memory controller is off, and writing it fails.
    if (!write(join(dir, "memory.max"), Math.round(limits.limitMb) * MB)) {
      rmdirSync(dir)
      return undefined
    }
    // No swap: a job at its limit is killed, it does not make the host swap itself to a crawl.
    write(join(dir, "memory.swap.max"), 0)
    write(join(dir, "memory.oom.group"), 1)
    return dir
  } catch {
    return undefined
  }
}

export function parseEvents(text: string) {
  const out: Record<string, number> = {}
  for (const line of text.split("\n")) {
    const [key, value] = line.trim().split(/\s+/)
    if (key && value !== undefined && Number.isFinite(Number(value))) out[key] = Number(value)
  }
  return out
}

/** How often the kernel killed something in the jail for going over its limit, and the most memory it held (MB). */
export function readJail(dir: string | undefined | null) {
  if (!dir) return { kills: 0, peakMb: 0 }
  let kills = 0
  let peakMb = 0
  try {
    kills = parseEvents(readFileSync(join(dir, "memory.events"), "utf8")).oom_kill ?? 0
  } catch {}
  try {
    peakMb = Math.round(Number(readFileSync(join(dir, "memory.peak"), "utf8")) / MB) || 0
  } catch {}
  return { kills, peakMb }
}

/** Removes a jail. A jail with a process left in it stays until the process is gone; sweep tries again. */
export function removeJail(dir: string | undefined | null) {
  if (!dir) return false
  try {
    rmdirSync(dir)
    return true
  } catch {
    return !existsSync(dir)
  }
}

/** Removes the jails of jobs that are gone, for example after a crash. `keep` holds the folders still in use. */
export function sweepJails(keep: Set<string>, roots?: string[]) {
  const base = jailBase(undefined, roots)
  if (!base) return 0
  let removed = 0
  try {
    for (const name of readdirSync(base)) {
      const dir = join(base, name)
      if (!keep.has(dir) && removeJail(dir)) removed++
    }
  } catch {}
  return removed
}
