import { Rpc } from "@opencode/plugin/rpc"
import { PARTS } from "./sync.js"
import { STATE_IDS } from "./states.js"
import { TASK_STATUS_IDS } from "./tasks.js"

const none = { type: "object", additionalProperties: false } as const
const idOnly = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  additionalProperties: false,
} as const

const entry = {
  type: "object",
  properties: {
    url: { type: "string" },
    pr: { type: ["number", "null"] },
    task: { type: "string" },
    title: { type: "string" },
    state: { enum: [...STATE_IDS] },
    note: { type: "string" },
    sessionID: { type: ["string", "null"] },
    updatedAt: { type: "number" },
    agent: { type: ["string", "null"] },
  },
  required: ["url", "pr", "task", "title", "state", "note", "sessionID", "updatedAt"],
  additionalProperties: false,
} as const

const task = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    status: { enum: [...TASK_STATUS_IDS] },
    parent: { type: ["string", "null"] },
    note: { type: "string" },
    sessionID: { type: ["string", "null"] },
    archived: { type: "boolean" },
    agent: { type: ["string", "null"] },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
  },
  required: ["id", "title", "status", "parent", "note", "sessionID", "archived", "createdAt", "updatedAt"],
  additionalProperties: false,
} as const

const state = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    description: { type: "string" },
    urgency: { type: "number" },
    terminal: { type: "boolean" },
  },
  required: ["id", "label", "description", "urgency", "terminal"],
  additionalProperties: false,
} as const

const question = {
  type: "object",
  properties: {
    id: { type: "string" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
    branch: { type: ["string", "null"] },
    question: { type: "string" },
    context: { type: "string" },
    options: {
      type: "array",
      items: {
        type: "object",
        properties: { label: { type: "string" }, description: { type: "string" }, recommended: { type: "boolean" } },
        required: ["label"],
        additionalProperties: false,
      },
    },
    status: { enum: ["pending", "answered", "dismissed", "lost"] },
    answer: { type: ["string", "null"] },
    askedAt: { type: "number" },
    answeredAt: { type: ["number", "null"] },
    thinking: { type: "boolean" },
    delivered: { type: "boolean" },
    thread: {
      type: "array",
      items: {
        type: "object",
        properties: { role: { enum: ["user", "assistant"] }, text: { type: "string" }, at: { type: "number" } },
        required: ["role", "text", "at"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "id",
    "sessionID",
    "agent",
    "branch",
    "question",
    "context",
    "options",
    "status",
    "answer",
    "askedAt",
    "answeredAt",
    "thinking",
    "delivered",
    "thread",
  ],
  additionalProperties: false,
} as const

const job = {
  type: "object",
  properties: {
    id: { type: "string" },
    command: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    cwd: { type: "string" },
    sessionID: { type: "string" },
    state: { enum: ["queued", "running"] },
    queuedAt: { type: "number" },
    startedAt: { type: ["number", "null"] },
    attempts: { type: "number" },
    restored: { type: "boolean" },
    paused: { type: "boolean" },
    peakMb: { type: "number" },
    budgetMb: { type: "number" },
    agent: { type: ["string", "null"] },
  },
  required: [
    "id",
    "command",
    "description",
    "weight",
    "cwd",
    "sessionID",
    "state",
    "queuedAt",
    "startedAt",
    "attempts",
    "restored",
    "paused",
    "peakMb",
    "budgetMb",
  ],
  additionalProperties: false,
} as const

const recent = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    exitCode: { type: ["number", "null"] },
    timedOut: { type: "boolean" },
    cancelled: { type: "boolean" },
    ranMs: { type: "number" },
    logFile: { type: "string" },
    finishedAt: { type: "number" },
    peakMb: { type: "number" },
    overBudget: { type: "boolean" },
    projectID: { type: "string" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
  },
  required: [
    "id",
    "description",
    "weight",
    "exitCode",
    "timedOut",
    "cancelled",
    "ranMs",
    "logFile",
    "finishedAt",
    "peakMb",
    "overBudget",
  ],
  additionalProperties: false,
} as const

const agent = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    name: { type: "string" },
    busy: { type: "boolean" },
    running: { type: "number" },
    lastActive: { type: ["number", "null"] },
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" }, status: { enum: [...TASK_STATUS_IDS] } },
        required: ["id", "title", "status"],
        additionalProperties: false,
      },
    },
    prs: {
      type: "array",
      items: {
        type: "object",
        properties: { url: { type: "string" }, pr: { type: ["number", "null"] }, title: { type: "string" }, state: { type: "string" } },
        required: ["url", "pr", "title", "state"],
        additionalProperties: false,
      },
    },
  },
  required: ["sessionID", "name", "busy", "running", "lastActive", "tasks", "prs"],
  additionalProperties: false,
} as const

// The accounts the board signs in to git hosts with. A token goes in with `addAccount` and never comes back out: nothing here, and
// nothing in the snapshot, carries one.
const account = {
  type: "object",
  properties: {
    id: { type: "string" },
    kind: { enum: ["github", "gitlab"] },
    host: { type: "string" },
    login: { type: "string" },
    addedAt: { type: "number" },
    default: { type: "boolean" },
    pinned: { type: "boolean" },
    source: { enum: ["saved", "env"] },
    refused: { type: "boolean" },
  },
  required: ["id", "kind", "host", "login", "addedAt", "default", "pinned", "source", "refused"],
  additionalProperties: false,
} as const

// The git account of the project and the others on its host (see view/project-accounts.ts).
const projectAccount = {
  type: "object",
  properties: {
    host: { type: ["string", "null"] },
    kind: { enum: ["github", "gitlab", null] },
    login: { type: ["string", "null"] },
    state: { enum: ["account", "none", "no-remote"] },
    choices: { type: "array", items: account },
  },
  required: ["host", "kind", "login", "state", "choices"],
  additionalProperties: false,
} as const

const snapshot = {
  type: "object",
  properties: {
    states: { type: "array", items: state },
    entries: { type: "array", items: entry },
    tasks: { type: "array", items: task },
    questions: { type: "array", items: question },
    agents: { type: "array", items: agent },
    account: projectAccount,
    queue: {
      type: "object",
      properties: {
        capacity: { type: "number" },
        used: { type: "number" },
        freeMemoryMb: { type: "number" },
        memPercent: { type: "number" },
        cpuPercent: { type: "number" },
        jobs: { type: "array", items: job },
        recent: { type: "array", items: recent },
      },
      required: ["capacity", "used", "freeMemoryMb", "memPercent", "cpuPercent", "jobs", "recent"],
      additionalProperties: false,
    },
  },
  required: ["states", "entries", "tasks", "questions", "agents", "queue"],
  additionalProperties: false,
} as const

// What the web board loads with `sync`: the same pieces as the snapshot, a job and a finished command cut down to what the
// board draws, and the load figures and the tab counts as pieces of their own.
const jobRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    sessionID: { type: "string" },
    state: { enum: ["queued", "running"] },
    queuedAt: { type: "number" },
    startedAt: { type: ["number", "null"] },
    restored: { type: "boolean" },
    paused: { type: "boolean" },
    agent: { type: ["string", "null"] },
  },
  required: ["id", "description", "weight", "sessionID", "state", "queuedAt", "startedAt", "restored", "paused"],
  additionalProperties: false,
} as const

const recentRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    description: { type: "string" },
    weight: { enum: ["light", "heavy", "watch"] },
    exitCode: { type: ["number", "null"] },
    timedOut: { type: "boolean" },
    cancelled: { type: "boolean" },
    finishedAt: { type: "number" },
    peakMb: { type: "number" },
    overBudget: { type: "boolean" },
    sessionID: { type: "string" },
    agent: { type: ["string", "null"] },
  },
  required: ["id", "description", "weight", "exitCode", "timedOut", "cancelled", "finishedAt", "peakMb", "overBudget"],
  additionalProperties: false,
} as const

const usage = {
  type: "object",
  properties: {
    capacity: { type: "number" },
    used: { type: "number" },
    freeMemoryMb: { type: "number" },
    memPercent: { type: "number" },
    cpuPercent: { type: "number" },
  },
  required: ["capacity", "used", "freeMemoryMb", "memPercent", "cpuPercent"],
  additionalProperties: false,
} as const

const counts = {
  type: "object",
  properties: { prs: { type: "number" }, questions: { type: "number" }, roadmap: { type: "number" }, agents: { type: "number" } },
  required: ["prs", "questions", "roadmap", "agents"],
  additionalProperties: false,
} as const

const piece = (data: object) =>
  ({ type: "object", properties: { hash: { type: "string" }, data }, required: ["hash", "data"], additionalProperties: false }) as const

const syncInput = {
  type: "object",
  properties: {
    /** The version (hash) the caller holds of each piece, by name. */
    have: { type: "object", properties: Object.fromEntries(PARTS.map((name) => [name, { type: "string" }])), additionalProperties: false },
    /** The pieces the caller wants. */
    want: { type: "array", items: { enum: [...PARTS] } },
  },
  required: ["have", "want"],
  additionalProperties: false,
} as const

const syncOutput = {
  type: "object",
  properties: {
    changed: {
      type: "object",
      properties: {
        states: piece({ type: "array", items: state }),
        entries: piece({ type: "array", items: entry }),
        tasks: piece({ type: "array", items: task }),
        questions: piece({ type: "array", items: question }),
        agents: piece({ type: "array", items: agent }),
        jobs: piece({ type: "array", items: jobRow }),
        recent: piece({ type: "array", items: recentRow }),
        usage: piece(usage),
        counts: piece(counts),
        account: piece(projectAccount),
      },
      additionalProperties: false,
    },
  },
  required: ["changed"],
  additionalProperties: false,
} as const

const accountList = {
  type: "object",
  properties: { accounts: { type: "array", items: account } },
  required: ["accounts"],
  additionalProperties: false,
} as const

const projectAccountRow = {
  type: "object",
  properties: {
    directory: { type: "string" },
    host: { type: ["string", "null"] },
    kind: { enum: ["github", "gitlab", null] },
    login: { type: ["string", "null"] },
    state: { enum: ["account", "none", "no-remote"] },
  },
  required: ["directory", "host", "kind", "login", "state"],
  additionalProperties: false,
} as const

const accountId = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  additionalProperties: false,
} as const

export const TheBoard = Rpc.define({
  id: "the-board",
  methods: {
    list: { input: none, output: snapshot },
    // The board in pieces: only the wanted ones the caller does not already hold, by hash (see sync.ts).
    sync: { input: syncInput, output: syncOutput },
    remove: {
      input: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
        additionalProperties: false,
      },
      output: none,
    },
    answer: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, answer: { type: "string" } },
        required: ["id", "answer"],
        additionalProperties: false,
      },
      output: none,
    },
    dismiss: { input: idOnly, output: none },
    accounts: { input: none, output: accountList },
    // Verifies the token with the host first, then saves the account under the login the host reports.
    addAccount: {
      input: {
        type: "object",
        properties: { kind: { enum: ["github", "gitlab"] }, host: { type: "string" }, token: { type: "string" } },
        required: ["kind", "host", "token"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { id: { type: "string" }, login: { type: "string" } }, required: ["id", "login"], additionalProperties: false },
    },
    // For the project switcher: which account each project would sign in with. Only logins and host names, never a token.
    projectAccounts: {
      input: {
        type: "object",
        properties: { projects: { type: "array", maxItems: 200, items: { type: "object", properties: { id: { type: "string" }, directory: { type: "string" } }, required: ["id", "directory"], additionalProperties: false } } },
        required: ["projects"],
        additionalProperties: false,
      },
      output: { type: "object", properties: { rows: { type: "array", items: projectAccountRow } }, required: ["rows"], additionalProperties: false },
    },
    removeAccount: { input: accountId, output: none },
    setDefaultAccount: { input: accountId, output: none },
    // This project uses the account on its host. An empty id goes back to the host's default; `host` says which one then.
    pinAccount: {
      input: { type: "object", properties: { id: { type: "string" }, host: { type: "string" } }, required: ["id"], additionalProperties: false },
      output: none,
    },
    // The token an installed gh or glab holds for a host, only as a yes or no: whether there is one to import.
    importable: {
      input: { type: "object", properties: { kind: { enum: ["github", "gitlab"] }, host: { type: "string" } }, required: ["kind", "host"], additionalProperties: false },
      output: { type: "object", properties: { available: { type: "boolean" } }, required: ["available"], additionalProperties: false },
    },
    importAccount: {
      input: { type: "object", properties: { kind: { enum: ["github", "gitlab"] }, host: { type: "string" } }, required: ["kind", "host"], additionalProperties: false },
      output: { type: "object", properties: { id: { type: "string" }, login: { type: "string" } }, required: ["id", "login"], additionalProperties: false },
    },
    archive: { input: idOnly, output: none },
    deleteTask: { input: idOnly, output: none },
    clear: {
      input: none,
      output: {
        type: "object",
        properties: { prs: { type: "number" }, tasks: { type: "number" }, questions: { type: "number" } },
        required: ["prs", "tasks", "questions"],
        additionalProperties: false,
      },
    },
    btw: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, text: { type: "string" } },
        required: ["id", "text"],
        additionalProperties: false,
      },
      output: none,
    },
  },
  events: {
    updated: { schema: none },
  },
})
