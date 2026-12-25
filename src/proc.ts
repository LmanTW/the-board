import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs"

const TAIL_BYTES = 20_000
const TAIL_LINES = 120

export function freeMemoryMb() {
  try {
    const line = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .find((l) => l.startsWith("MemAvailable:"))
    return line ? Math.floor(Number(line.split(/\s+/)[1]) / 1024) : Infinity
  } catch {
    return Infinity
  }
}

/** The machine's RAM in MB, or undefined where /proc/meminfo cannot be read. */
export function totalMemoryMb() {
  try {
    const line = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .find((l) => l.startsWith("MemTotal:"))
    const mb = line ? Math.floor(Number(line.split(/\s+/)[1]) / 1024) : 0
    return mb > 0 ? mb : undefined
  } catch {
    return undefined
  }
}

let cpuSample = { idle: 0, total: 0, at: 0, pct: 0 }

export function systemUsage() {
  let memPercent = 0
  try {
    const info = readFileSync("/proc/meminfo", "utf8")
    const field = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1] ?? 0)
    const total = field("MemTotal")
    if (total > 0) memPercent = Math.round((100 * (total - field("MemAvailable"))) / total)
  } catch {}
  try {
    const parts = readFileSync("/proc/stat", "utf8").split("\n")[0].trim().split(/\s+/).slice(1, 9).map(Number)
    const total = parts.reduce((a, b) => a + b, 0)
    const idle = parts[3] + (parts[4] ?? 0)
    const now = Date.now()
    if (now - cpuSample.at >= 1000) {
      const pct = cpuSample.at && total > cpuSample.total ? Math.round(100 * (1 - (idle - cpuSample.idle) / (total - cpuSample.total))) : 0
      cpuSample = { idle, total, at: now, pct: Math.max(0, Math.min(100, pct)) }
    }
  } catch {}
  return { memPercent, cpuPercent: cpuSample.pct }
}

export function readProc(pid: number): { state: string; start: string } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return { state: rest[0], start: rest[19] }
  } catch {
    return undefined
  }
}

export function bootId() {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  } catch {
    return ""
  }
}

export function isAlive(job: { pid: number | null; pidStart: string | null }) {
  if (job.pid === null) return false
  const proc = readProc(job.pid)
  if (!proc || proc.state === "Z") return false
  return !job.pidStart || proc.start === job.pidStart
}

export function sessionUsage(sid: number) {
  let kb = 0
  const pids: number[] = []
  const page = 4
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      if (Number(rest[3]) !== sid || rest[0] === "Z") continue
      kb += Number(rest[21]) * page
      pids.push(Number(name))
    } catch {}
  }
  return { mb: Math.round(kb / 1024), pids }
}

export function readExit(file: string) {
  try {
    const code = Number.parseInt(readFileSync(file, "utf8").trim(), 10)
    return Number.isNaN(code) ? undefined : code
  } catch {
    return undefined
  }
}

const CHECK_MARK = /^--- check at \d{2}:\d{2}:\d{2} ---$/

export function lastCheck(tail: string) {
  const lines = tail.split("\n")
  const at = lines.findLastIndex((line) => CHECK_MARK.test(line))
  return at === -1 ? tail : lines.slice(at + 1).join("\n").trim()
}

export function readTail(file: string) {
  try {
    const fd = openSync(file, "r")
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      return buffer.toString("utf8").split("\n").slice(-TAIL_LINES).join("\n")
    } finally {
      closeSync(fd)
    }
  } catch {
    return ""
  }
}

