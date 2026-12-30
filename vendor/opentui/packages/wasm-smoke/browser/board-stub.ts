// Sample board data and a BoardApi that serves it from memory, so the real board view can be exercised in a
// page without a server. answer/dismiss/archive/btw change the data and notify, like the server does.
import { STATES } from "../../../../../src/states.ts"
import type { Snapshot } from "../../../../../src/board.ts"
import type { BoardApi } from "../../../../../src/view/host.ts"
import type { PublicAccount } from "../../../../../src/forge/accounts.ts"
import type { ProjectAccountRow } from "../../../../../src/view/project-accounts.ts"

const now = Date.now()
const minutes = (n: number) => now - n * 60_000

export function createStubApi() {
  let snapshot: Snapshot = {
    states: STATES.map((s) => ({ ...s })),
    entries: [
      { url: "https://github.com/acme/app/pull/101", pr: 101, task: "wasm", title: "Build OpenTUI for WebAssembly", state: "waiting_human", note: "Needs a decision on the image decoders.", sessionID: "ses_1", agent: "amber", updatedAt: minutes(3) },
      { url: "https://github.com/acme/app/pull/98", pr: 98, task: "binding", title: "Wasm FFI backend for core", state: "waiting_review", note: "", sessionID: "ses_2", agent: "birch", updatedAt: minutes(41) },
      { url: "https://github.com/acme/app/pull/95", pr: 95, task: "host", title: "Board host interface", state: "waiting_ci", note: "CI running on branch wasm.", sessionID: null, agent: null, updatedAt: minutes(8) },
    ],
    tasks: [
      { id: "web-board", title: "Web board", status: "working", parent: null, note: "", sessionID: "ses_1", archived: false, agent: "amber", createdAt: now - 9e6, updatedAt: now - 1e5 },
      { id: "wasm", title: "OpenTUI WASM build", status: "completed", parent: "web-board", note: "", sessionID: "ses_1", archived: false, agent: "amber", createdAt: now - 8e6, updatedAt: now - 2e5 },
      { id: "binding", title: "JS binding over WASM", status: "in_review", parent: "web-board", note: "", sessionID: "ses_2", archived: false, agent: "amber", createdAt: now - 7e6, updatedAt: now - 3e5 },
      { id: "host", title: "Board host interface", status: "pending", parent: "web-board", note: "", sessionID: null, archived: false, agent: null, createdAt: now - 6e6, updatedAt: now - 4e5 },
    ],
    questions: [
      {
        id: "q1", sessionID: "ses_1", agent: "amber", branch: "wasm",
        question: "Ship the image decoders in the wasm build?",
        context: "The module imports 11 env.ot_image_* functions that are stubbed. The board never shows images, so they could stay out.",
        options: [
          { label: "Leave them out", description: "Smaller module, images unsupported.", recommended: true },
          { label: "Compile libwebp and stb", description: "About 300 KB more." },
        ],
        status: "pending", answer: null, askedAt: minutes(5), answeredAt: null, thinking: false, delivered: false, thread: [],
      },
    ],
    agents: [
      {
        sessionID: "ses_1", name: "amber", busy: true, running: 0, lastActive: now,
        tasks: [{ id: "web-board", title: "Web board", status: "working" }],
        prs: [{ url: "https://github.com/acme/app/pull/101", pr: 101, title: "Build OpenTUI for WebAssembly", state: "waiting_human" }],
      },
      {
        sessionID: "ses_2", name: "birch", busy: false, running: 0, lastActive: minutes(12),
        tasks: [{ id: "binding", title: "JS binding over WASM", status: "in_review" }],
        prs: [{ url: "https://github.com/acme/app/pull/98", pr: 98, title: "Wasm FFI backend for core", state: "waiting_review" }],
      },
      {
        sessionID: "ses_4", name: "dune", busy: false, running: 2, lastActive: now,
        tasks: [
          { id: "host", title: "Board host interface", status: "pending" },
          { id: "docs", title: "Docs for the wasm build", status: "blocked" },
        ],
        prs: [],
      },
      {
        sessionID: "ses_5", name: "elm", busy: false, running: 0, lastActive: minutes(95),
        tasks: [],
        prs: [{ url: "https://github.com/acme/app/pull/95", pr: 95, title: "Board host interface", state: "waiting_ci" }],
      },
      { sessionID: "ses_3", name: "cedar", busy: false, running: 0, lastActive: minutes(60 * 5), tasks: [], prs: [] },
    ],
    queue: {
      capacity: 3, used: 1, freeMemoryMb: 9000, memPercent: 24, cpuPercent: 17,
      jobs: [{ id: "q1", command: "zig build wasm", description: "Rebuild wasm", weight: "heavy", cwd: "/", sessionID: "ses_1", state: "running", queuedAt: minutes(2), startedAt: minutes(2), attempts: 1, restored: false, paused: false, peakMb: 600, budgetMb: 4000, agent: "amber" }, { id: "q2", command: "bun test", description: "Run the test suite", weight: "light", cwd: "/", sessionID: "ses_2", state: "queued", queuedAt: minutes(1), startedAt: null, attempts: 0, restored: false, paused: false, peakMb: 0, budgetMb: 1000, agent: "birch" }],
      recent: [{ id: "q0", description: "Typecheck the board", weight: "light", exitCode: 0, timedOut: false, cancelled: false, ranMs: 3000, logFile: "", finishedAt: minutes(1), peakMb: 270, overBudget: false, agent: "amber" }],
    },
  }
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener())
  const calls: { method: string; input: unknown }[] = []
  let accounts: PublicAccount[] = [
    { id: "github:github.com:alma-dev", kind: "github", host: "github.com", login: "alma-dev", addedAt: Date.now() - 9e8, default: true, pinned: false, source: "saved", refused: false },
    { id: "github:github.com:alma-work", kind: "github", host: "github.com", login: "alma-work", addedAt: Date.now() - 5e8, default: false, pinned: true, source: "saved", refused: false },
    { id: "gitlab:gitlab.example.org:alma", kind: "gitlab", host: "gitlab.example.org", login: "alma", addedAt: Date.now() - 2e8, default: true, pinned: false, source: "saved", refused: true },
  ]
  const api: BoardApi = {
    // The sample project is on github.com: its account is the one pinned here, else the host's default, as the server works it out.
    list: async () => {
      const onHost = accounts.filter((a) => a.host === "github.com")
      const used = onHost.find((a) => a.pinned) ?? onHost.find((a) => a.default) ?? onHost[0]
      return structuredClone({ ...snapshot, account: { host: "github.com", kind: "github" as const, login: used?.login ?? null, state: used ? ("account" as const) : ("none" as const), choices: structuredClone(onHost) } })
    },
    remove: async (input) => void calls.push({ method: "remove", input }),
    answer: async (input) => {
      calls.push({ method: "answer", input })
      snapshot = { ...snapshot, questions: snapshot.questions.map((q) => (q.id === input.id ? { ...q, status: "answered", answer: input.answer } : q)) }
      notify()
    },
    dismiss: async (input) => void calls.push({ method: "dismiss", input }),
    archive: async (input) => {
      calls.push({ method: "archive", input })
      snapshot = { ...snapshot, tasks: snapshot.tasks.map((t) => (t.id === input.id ? { ...t, archived: true } : t)) }
      notify()
    },
    deleteTask: async (input) => {
      calls.push({ method: "deleteTask", input })
      const gone = new Set([input.id])
      for (let grew = true; grew; ) {
        grew = false
        for (const t of snapshot.tasks) if (t.parent && gone.has(t.parent) && !gone.has(t.id)) (gone.add(t.id), (grew = true))
      }
      snapshot = { ...snapshot, tasks: snapshot.tasks.filter((t) => !gone.has(t.id)), entries: snapshot.entries.filter((e) => !gone.has(e.task)) }
      notify()
    },
    btw: async (input) => {
      calls.push({ method: "btw", input })
      snapshot = {
        ...snapshot,
        questions: snapshot.questions.map((q) =>
          q.id === input.id ? { ...q, thread: [...q.thread, { role: "user", text: input.text, at: Date.now() }, { role: "assistant", text: "Short answer: yes, it is safe to leave them out.", at: Date.now() }] } : q,
        ),
      }
    },
    accounts: async () => ({ accounts: structuredClone(accounts) }),
    addAccount: async (input) => {
      calls.push({ method: "addAccount", input: { ...input, token: "(hidden)" } })
      if (input.token.length < 8) throw new Error(`${input.kind === "github" ? "GitHub" : "GitLab"} (${input.host}) refused the token (401). Check the token.`)
      const login = input.kind === "github" ? "alma-dev" : "alma"
      const id = `${input.kind}:${input.host}:${login}`
      if (!accounts.some((a) => a.id === id)) accounts.push({ id, kind: input.kind, host: input.host, login, addedAt: Date.now(), default: !accounts.some((a) => a.host === input.host), pinned: false, source: "saved", refused: false })
      notify()
      return { id, login }
    },
    removeAccount: async (input) => {
      calls.push({ method: "removeAccount", input })
      accounts = accounts.filter((a) => a.id !== input.id)
      notify()
    },
    setDefaultAccount: async (input) => {
      calls.push({ method: "setDefaultAccount", input })
      const host = accounts.find((a) => a.id === input.id)?.host
      accounts = accounts.map((a) => (a.host === host ? { ...a, default: a.id === input.id } : a))
      notify()
    },
    pinAccount: async (input) => {
      calls.push({ method: "pinAccount", input })
      const host = input.id ? accounts.find((a) => a.id === input.id)?.host : input.host
      accounts = accounts.map((a) => (a.host === host ? { ...a, pinned: a.id === input.id } : a))
      notify()
    },
    projectAccounts: async (input) => ({
      rows: input.projects.map((project): ProjectAccountRow => {
        if (project.directory.includes("wasm-smoke")) return { directory: project.directory, host: null, kind: null, login: null, state: "no-remote" }
        if (project.directory.includes("billing")) return { directory: project.directory, host: "gitlab.example.org", kind: "gitlab", login: "alma", state: "account" }
        return { directory: project.directory, host: "github.com", kind: "github", login: accounts.find((a) => a.host === "github.com" && a.pinned)?.login ?? accounts.find((a) => a.host === "github.com" && a.default)?.login ?? null, state: "account" }
      }),
    }),
    importable: async (input) => ({ available: input.host === "github.com" }),
    importAccount: async (input) => ({ id: `${input.kind}:${input.host}:imported`, login: "imported" }),
    onUpdated(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return { api, calls }
}
