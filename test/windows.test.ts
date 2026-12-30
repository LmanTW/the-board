import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { replaceFile } from "../src/proc.ts"
import { CommandQueue } from "../src/queue.ts"
import { aclPrincipals, gitBash, processStart, WINDOWS, windowsBootId } from "../src/windows.ts"

const input = (command: string, extra = {}) => ({ command, wrapped: command, description: "Windows test", weight: "light" as const, cwd: tmpdir(), sessionID: "ses_x", projectID: "p", ...extra })
const until = async (done: () => boolean, ms = 30_000) => {
  for (const start = Date.now(); !done() && Date.now() - start < ms; ) await new Promise((r) => setTimeout(r, 50))
  expect(done()).toBe(true)
}

test("the names in an icacls listing, with or without spaces, and a SID that does not resolve", () => {
  const file = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\board accounts-x\\accounts.json"
  const listing = [
    `${file} NT AUTHORITY\\SYSTEM:(F)`,
    `${" ".repeat(file.length + 1)}BUILTIN\\Administrators:(F)`,
    `${" ".repeat(file.length + 1)}S-1-5-21-1-2-3-1001:(I)(F)`,
    `${" ".repeat(file.length + 1)}DESKTOP\\alma:(R,W)`,
    "",
    "Successfully processed 1 files; Failed processing 0 files",
    "",
  ].join("\r\n")
  expect(aclPrincipals(listing, file)).toEqual(["NT AUTHORITY\\SYSTEM", "BUILTIN\\Administrators", "S-1-5-21-1-2-3-1001", "DESKTOP\\alma"])
  expect(aclPrincipals("Successfully processed 1 files; Failed processing 0 files\n", file)).toEqual([])
})

test("a finished temporary file takes the place of the file, on every system", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board replace-"))
  const file = join(dir, "state.json")
  const tmp = `${file}.tmp`
  await Bun.write(file, "old")
  await Bun.write(tmp, "new")
  replaceFile(tmp, file)
  expect(readFileSync(file, "utf8")).toBe("new")
  expect(existsSync(tmp)).toBe(false)
})

describe.skipIf(!WINDOWS)("the queue on Windows", () => {
  const open = (options = {}) => {
    const logDir = mkdtempSync(join(tmpdir(), "board queue-"))
    const queue = new CommandQueue({ logDir, batchMs: 50, minFreeMb: { light: 1 }, ...options })
    const got: string[] = []
    queue.attach("p", async (_session, text) => void got.push(text))
    return { queue, got, logDir }
  }
  const run = async (command: string, options = {}, extra = {}) => {
    const { queue, got, logDir } = open(options)
    try {
      queue.runInBackground(input(command, extra))
      await until(() => got.length > 0)
      return { text: got[0]!.split("## Command Output")[1] ?? got[0]!, full: got[0]!, recent: queue.snapshot("p").recent[0]!, logDir }
    } finally {
      queue.dispose()
    }
  }

  test("Git Bash is found and this process has a start time", () => {
    expect(gitBash()).toEndWith("bash.exe")
    expect(processStart(process.pid)).toBe(processStart(process.pid)!)
    expect(processStart(process.pid)).toMatch(/^\d+$/)
    expect(processStart(0x7ffffff0)).toBeUndefined()
    expect(windowsBootId()).toMatch(/^boot-\d+$/)
  })

  test("quotes, several lines, other scripts and the tools of Git arrive as written", async () => {
    const { text, recent, logDir } = await run(`printf '%s\\n' "a  \\"b\\" 'c'" '*' '\u4f60\u597d'\nuname -o; echo "CI=$CI"; git --version`)
    expect(recent.exitCode).toBe(0)
    for (const part of [`a  "b" 'c'`, "\n*\n", "\u4f60\u597d", "Msys", "CI=1", "git version"]) expect(text).toContain(part)
    expect(readdirSync(logDir).some((name) => name.endsWith(".sh"))).toBe(false)
  }, 40_000)

  test("the exit code is reported, and so is a folder that is not there", async () => {
    expect((await run("echo no >&2; exit 7")).recent.exitCode).toBe(7)
    const missing = await run("true", {}, { cwd: join(tmpdir(), "does-not-exist") })
    expect(missing.recent.exitCode).toBe(127)
    expect(missing.full).toContain("could not start")
  }, 60_000)

  const ticking = (file: string) => `(while true; do date +%s%N >"${file.replaceAll("\\", "/")}"; sleep 0.2; done) & sleep 60`
  const stopped = async (file: string) => {
    const last = readFileSync(file, "utf8")
    await new Promise((r) => setTimeout(r, 1000))
    expect(readFileSync(file, "utf8")).toBe(last)
  }

  test("cancelling ends the whole process tree", async () => {
    const { queue, got, logDir } = open()
    const file = join(logDir, "tick")
    const id = queue.runInBackground(input(ticking(file)))
    await until(() => existsSync(file))
    expect(queue.stop(id, "p")).toBe("killing")
    await until(() => got.length > 0)
    expect(queue.snapshot("p").recent[0]!.cancelled).toBe(true)
    await stopped(file)
    queue.dispose()
  }, 60_000)

  test("a timeout ends the job", async () => {
    expect((await run("sleep 60", {}, { timeoutSec: 2 })).recent.timedOut).toBe(true)
  }, 40_000)

  const alloc = (mb: number) => `"${process.execPath.replaceAll("\\", "/")}" -e 'const a = []; for (let i = 0; i < ${mb / 10}; i++) a.push(Buffer.alloc(10_000_000, 1)); console.log("survived"); setTimeout(() => console.log(a.length), 4000)'`

  test("memory is measured, and a job over its budget is stopped", async () => {
    const fine = await run(alloc(200), { budgetMb: { light: 1500 } })
    expect(fine.text).toContain("survived")
    expect(fine.recent.peakMb).toBeGreaterThan(200)
    const polled = await run(alloc(600), { budgetMb: { light: 300 }, hardLimit: false })
    expect(polled.recent.overBudget).toBe(true)
    const refused = await run(alloc(3000), { budgetMb: { light: 1000 }, hardLimitFactor: 1 })
    expect(refused.recent.overBudget).toBe(true)
    expect(refused.text).not.toContain("survived")
  }, 90_000)

  test("a job outlives the server that started it, and the next one can stop it", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "board queue-"))
    const file = join(logDir, "tick")
    const code = `const { CommandQueue } = await import(${JSON.stringify(new URL("../src/queue.ts", import.meta.url).href)}); const q = new CommandQueue({ logDir: ${JSON.stringify(logDir)}, minFreeMb: { light: 1 } }); q.runInBackground(${JSON.stringify(input(ticking(file)))}); setTimeout(() => process.exit(0), 1500)`
    const first = Bun.spawn([process.execPath, "-e", code], { stdio: ["ignore", "inherit", "inherit"], windowsHide: true })
    expect(await first.exited).toBe(0)
    await until(() => existsSync(file))
    const queue = new CommandQueue({ logDir, batchMs: 50 })
    const got: string[] = []
    queue.attach("p", async (_session, text) => void got.push(text))
    const [job] = queue.snapshot("p").jobs
    expect(job).toMatchObject({ state: "running", restored: true })
    expect(queue.stop(job!.id, "p")).toBe("killing")
    await until(() => got.length > 0)
    await stopped(file)
    queue.dispose()
  }, 60_000)
})
