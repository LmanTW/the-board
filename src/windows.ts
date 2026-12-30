import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { userInfo } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"

/**
 * What the queue needs from Windows, which has no /proc, process groups, `nice` or cgroups. Every job runs in a job object:
 * it holds the whole process tree, so it gives the job's processes, their memory, a limit the kernel enforces, the priority
 * and a way to end all of them. A handle to the job object is left inside the job's first process, which keeps its name
 * alive, so a restarted server opens it again by name.
 */

export const WINDOWS = process.platform === "win32"

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const PROCESS_SUSPEND_RESUME = 0x0800
const STILL_ACTIVE = 259
const CREATE_SUSPENDED = 0x4
const CREATE_NEW_PROCESS_GROUP = 0x200
const CREATE_BREAKAWAY_FROM_JOB = 0x01000000
const CREATE_NO_WINDOW = 0x08000000
const BELOW_NORMAL_PRIORITY_CLASS = 0x4000
const JOB_OBJECT_ALL_ACCESS = 0x1f001f
const JOB_LIMIT_PRIORITY_CLASS = 0x20
const JOB_LIMIT_JOB_MEMORY = 0x200
const DUPLICATE_SAME_ACCESS = 0x2
const JOB_PROCESS_ID_LIST = 3
const JOB_EXTENDED_LIMITS = 9
const HKEY_LOCAL_MACHINE = 0xffffffff80000002n
const RRF_RT_REG_DWORD = 0x10
const MAX_PIDS = 4096
const MB = 1024 * 1024

const load = () => {
  const { dlopen } = createRequire(import.meta.url)("bun:ffi") as { dlopen: (name: string, symbols: Record<string, unknown>) => { symbols: Record<string, (...args: unknown[]) => any> } }
  const h = "u64"
  const kernel = dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: h },
    CloseHandle: { args: [h], returns: "i32" },
    GetCurrentProcess: { args: [], returns: h },
    GetLastError: { args: [], returns: "u32" },
    GetExitCodeProcess: { args: [h, "ptr"], returns: "i32" },
    GetProcessTimes: { args: [h, "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    K32GetProcessMemoryInfo: { args: [h, "ptr", "u32"], returns: "i32" },
    CreateProcessW: { args: ["ptr", "ptr", "ptr", "ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    ResumeThread: { args: [h], returns: "u32" },
    TerminateProcess: { args: [h, "u32"], returns: "i32" },
    DuplicateHandle: { args: [h, h, h, "ptr", "u32", "i32", "u32"], returns: "i32" },
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: h },
    OpenJobObjectW: { args: ["u32", "i32", "ptr"], returns: h },
    AssignProcessToJobObject: { args: [h, h], returns: "i32" },
    SetInformationJobObject: { args: [h, "i32", "ptr", "u32"], returns: "i32" },
    QueryInformationJobObject: { args: [h, "i32", "ptr", "u32", "ptr"], returns: "i32" },
    TerminateJobObject: { args: [h, "u32"], returns: "i32" },
  }).symbols
  const nt = dlopen("ntdll.dll", {
    NtSuspendProcess: { args: [h], returns: "i32" },
    NtResumeProcess: { args: [h], returns: "i32" },
  }).symbols
  const registry = dlopen("advapi32.dll", {
    RegGetValueW: { args: [h, "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  }).symbols
  return { ...kernel, ...nt, ...registry } as Record<string, (...args: unknown[]) => any>
}

let loaded: ReturnType<typeof load> | undefined
const api = () => (loaded ??= load())

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le")
const valid = (handle: unknown) => BigInt(handle as number | bigint) !== 0n

function withProcess<T>(pid: number, access: number, use: (handle: unknown) => T): T | undefined {
  const handle = api().OpenProcess(access, 0, pid)
  if (!valid(handle)) return undefined
  try {
    return use(handle)
  } finally {
    api().CloseHandle(handle)
  }
}

const createdAt = (handle: unknown) => {
  const times = [0, 1, 2, 3].map(() => Buffer.alloc(8))
  return api().GetProcessTimes(handle, ...times) ? times[0]!.readBigUInt64LE().toString() : undefined
}

/** When a running process was created, which tells it from a later one with the same pid. undefined when it is gone. */
export function processStart(pid: number) {
  return withProcess(pid, PROCESS_QUERY_LIMITED_INFORMATION, (handle) => {
    const code = Buffer.alloc(4)
    if (!api().GetExitCodeProcess(handle, code) || code.readUInt32LE() !== STILL_ACTIVE) return undefined
    return createdAt(handle)
  })
}

/** Windows counts its starts in the registry. */
export function windowsBootId() {
  const value = Buffer.alloc(4)
  const size = Buffer.alloc(4)
  size.writeUInt32LE(4)
  const key = wide("SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters")
  return api().RegGetValueW(HKEY_LOCAL_MACHINE, key, wide("BootId"), RRF_RT_REG_DWORD, null, value, size) === 0 ? `boot-${value.readUInt32LE()}` : ""
}

const handles = new Map<string, unknown>()

function jobHandle(name: string | undefined) {
  if (!name) return undefined
  const known = handles.get(name)
  if (known !== undefined) return known
  const handle = api().OpenJobObjectW(JOB_OBJECT_ALL_ACCESS, 0, wide(name))
  if (!valid(handle)) return undefined
  handles.set(name, handle)
  return handle
}

/** Git for Windows' bash. The `bash.exe` in System32 is WSL's: it runs commands inside a Linux machine. */
export function gitBash(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? ""
  const fromGit = path
    .split(delimiter)
    .filter((dir) => dir && existsSync(join(dir, "git.exe")))
    .flatMap((dir) => [join(dirname(dir), "bin", "bash.exe"), join(dirname(dirname(dir)), "bin", "bash.exe")])
  const usual = [env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")].flatMap((dir) => (dir ? [join(dir, "Git", "bin", "bash.exe")] : []))
  return [env.THE_BOARD_BASH ?? "", ...fromGit, ...usual].find((file) => file && existsSync(file))
}

const system32 = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name)

let ownSid: string | undefined

/**
 * The current user's security identifier. It names the user the same way for a local account, a domain account and a Microsoft
 * account, where "DOMAIN\\name" may not resolve (a Microsoft account's name is not the folder's).
 */
export function userSid() {
  if (ownSid) return ownSid
  try {
    const out = execFileSync(system32("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true, timeout: 10_000 }).toString()
    ownSid = out.match(/S-1-[\d-]+/)?.[0]
  } catch {}
  return ownSid
}

/**
 * The names in an `icacls` listing. The first line starts with the file's path and the rest are indented; a name can hold spaces
 * ("NT AUTHORITY\\SYSTEM"), so a line is cut at its last ":(" and not at its words. A name that does not resolve is printed as its SID.
 */
export function aclPrincipals(listing: string, file: string) {
  const names: string[] = []
  for (const raw of listing.split(/\r?\n/)) {
    const at = raw.indexOf(file)
    const line = (at >= 0 ? raw.slice(at + file.length) : raw).trim()
    const entry = line.match(/^(.+):((?:\([^()]*\))+)$/)
    if (entry) names.push(entry[1]!)
  }
  return names
}

/**
 * Leaves a file to the current user alone, which a file mode does not do on Windows. Throws when it cannot: the caller is about to
 * put a token in the file, and a file that others can read must not get one.
 *
 * Removing what the folder passes down is not enough. A file made by an elevated process also gets explicit entries of its own
 * (Administrators, SYSTEM, the user), which "/inheritance:r" leaves. So every entry that is left is taken off, and the owner is granted
 * the file last: a failure in between leaves a file nobody but its owner can open, not one anybody can.
 */
export function ownerOnly(file: string) {
  const path = resolve(file)
  const icacls = (args: string[]) => execFileSync(system32("icacls.exe"), [path, ...args], { windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).toString()
  const sid = userSid()
  const user = sid ? `*${sid}` : [process.env.USERDOMAIN, userInfo().username].filter(Boolean).join("\\")
  try {
    icacls(["/inheritance:r"])
    for (const name of aclPrincipals(icacls([]), path)) icacls(["/remove", /^S-1-/.test(name) ? `*${name}` : name])
    icacls(["/grant:r", `${user}:F`])
  } catch (error) {
    throw new Error(`Could not limit ${file} to its owner: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Starts a bash script in a job object of its own, with no window. Throws when it cannot. */
export function startJob(input: { name: string; script: string; cwd: string; limitMb?: number }) {
  const bash = gitBash()
  if (!bash) throw new Error("Git for Windows was not found. Install it from https://git-scm.com, or set THE_BOARD_BASH to its bash.exe.")
  const k = api()
  const fail = (what: string) => new Error(`${what} failed (Windows error ${k.GetLastError()})`)
  const job = k.CreateJobObjectW(null, wide(input.name))
  if (!valid(job)) throw fail("CreateJobObject")
  try {
    const limits = Buffer.alloc(144)
    limits.writeUInt32LE(JOB_LIMIT_PRIORITY_CLASS | (input.limitMb ? JOB_LIMIT_JOB_MEMORY : 0), 16)
    limits.writeUInt32LE(BELOW_NORMAL_PRIORITY_CLASS, 56)
    if (input.limitMb) limits.writeBigUInt64LE(BigInt(Math.round(input.limitMb)) * BigInt(MB), 120)
    if (!k.SetInformationJobObject(job, JOB_EXTENDED_LIMITS, limits, limits.length)) throw fail("SetInformationJobObject")

    const startup = Buffer.alloc(104)
    startup.writeUInt32LE(startup.length)
    const info = Buffer.alloc(24)
    const line = `"${bash}" "${input.script.replaceAll("\\", "/")}"`
    const flags = CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    const create = (extra: number) => k.CreateProcessW(wide(bash), wide(line), null, null, 0, flags | extra, null, wide(input.cwd), startup, info)
    // Out of the server's own job object where that is allowed, so a job outlives a restart of the server.
    if (!create(CREATE_BREAKAWAY_FROM_JOB) && !create(0)) throw fail(`Starting bash in ${input.cwd}`)
    const child = info.readBigUInt64LE(0)
    const thread = info.readBigUInt64LE(8)
    const pid = info.readUInt32LE(16)
    try {
      // It is still suspended, so nothing it starts can be outside the job object.
      if (!k.AssignProcessToJobObject(job, child)) {
        const error = fail("AssignProcessToJobObject")
        k.TerminateProcess(child, 1)
        throw error
      }
      k.DuplicateHandle(k.GetCurrentProcess(), job, child, Buffer.alloc(8), 0, 0, DUPLICATE_SAME_ACCESS)
      const start = createdAt(child) ?? null
      k.ResumeThread(thread)
      handles.set(input.name, job)
      return { pid, start }
    } finally {
      k.CloseHandle(thread)
      k.CloseHandle(child)
    }
  } catch (error) {
    k.CloseHandle(job)
    throw error
  }
}

/** The memory the job's processes hold, and their pids. */
export function jobUsage(name: string | undefined) {
  const pids: number[] = []
  let bytes = 0
  const job = jobHandle(name)
  if (job === undefined) return { mb: 0, pids }
  const list = Buffer.alloc(8 + 8 * MAX_PIDS)
  api().QueryInformationJobObject(job, JOB_PROCESS_ID_LIST, list, list.length, null)
  for (let i = 0; i < Math.min(list.readUInt32LE(4), MAX_PIDS); i++) {
    const pid = Number(list.readBigUInt64LE(8 + 8 * i))
    pids.push(pid)
    withProcess(pid, PROCESS_QUERY_LIMITED_INFORMATION, (handle) => {
      const counters = Buffer.alloc(72)
      counters.writeUInt32LE(counters.length)
      if (api().K32GetProcessMemoryInfo(handle, counters, counters.length)) bytes += Number(counters.readBigUInt64LE(16))
    })
  }
  return { mb: Math.round(bytes / MB), pids }
}

/**
 * True when the job ran into its memory limit. Windows refuses the allocation instead of killing the job, so the program
 * ends with an error of its own; the most memory the job ever held shows why.
 */
export function hitLimit(name: string | undefined, exitCode: number | null) {
  const job = jobHandle(name)
  if (job === undefined || exitCode === 0) return false
  const limits = Buffer.alloc(144)
  if (!api().QueryInformationJobObject(job, JOB_EXTENDED_LIMITS, limits, limits.length, null)) return false
  if (!(limits.readUInt32LE(16) & JOB_LIMIT_JOB_MEMORY)) return false
  return Number(limits.readBigUInt64LE(136)) >= Number(limits.readBigUInt64LE(120)) * 0.95
}

/** Ends every process of the job. */
export function terminateJob(name: string | undefined) {
  const job = jobHandle(name)
  return job !== undefined && api().TerminateJobObject(job, 1) !== 0
}

export function suspendJob(name: string | undefined, suspend: boolean) {
  const { pids } = jobUsage(name)
  for (const pid of pids) withProcess(pid, PROCESS_SUSPEND_RESUME, (handle) => (suspend ? api().NtSuspendProcess(handle) : api().NtResumeProcess(handle)))
  return pids.length > 0
}

export function closeJob(name: string | undefined) {
  if (!name || !handles.has(name)) return
  api().CloseHandle(handles.get(name))
  handles.delete(name)
}
