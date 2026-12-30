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

const snapshot = {
  type: "object",
  properties: {
    states: { type: "array", items: state },
    entries: { type: "array", items: entry },
    tasks: { type: "array", items: task },
    questions: { type: "array", items: question },
    agents: { type: "array", items: agent },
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
      },
      additionalProperties: false,
    },
  },
  required: ["changed"],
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
