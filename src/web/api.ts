import { emptySnapshot, type Snapshot } from "../board.js"
import { mergeParts, tabParts, type Part, type Parts } from "../sync.js"
import type { BoardApi } from "../view/host.js"

export interface ProjectInfo {
  /** OpenCode's id for the project: the key a pinned account is kept under. */
  id: string
  /** The project's directory, which is what the board RPC takes as x-opencode-directory. */
  directory: string
  /** Last part of the directory, for display. */
  name: string
  /** When the project was last active, in milliseconds since the epoch. 0 when unknown. */
  active: number
}

export interface HttpApiOptions {
  /** The OpenCode server, for example http://127.0.0.1:49374. */
  baseUrl: string
  /**
   * The server password, for talking to an OpenCode server directly: requests use HTTP Basic auth with the user
   * name "opencode". Leave it out when a page server in front holds the password behind a session cookie.
   */
  password?: string
  /** Called when the server answers 401, which means the session or the password is no longer good. */
  onSignedOut?: () => void
  /** The project directory whose board to show. Sent as the x-opencode-directory header. */
  directory: string
  fetch?: typeof fetch
  /**
   * Where the last snapshot of each project is kept between page loads, so the board paints at once and refreshes in the
   * background. Leave it out to cache in memory only. Cleared by `clearCache` (at sign-out).
   */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
  now?: () => number
  /** Board updates that arrive within this many ms of the last one are merged into one call. Default 300; 0 passes each on. */
  coalesceMs?: number
  /** A snapshot is written to storage at most this often (ms). Default 2000; 0 writes at once. */
  persistMs?: number
  /** How long an event stream with no listener is kept open, so a project switch that resubscribes reuses it. Default 1000. */
  graceMs?: number
}

/** How long a stored snapshot may be shown at first paint, and how many projects are kept. */
const STORE_KEY = "the-board.snapshots"
const STORE_MAX_AGE_MS = 24 * 60 * 60 * 1000
const STORE_MAX_PROJECTS = 8
/** The project list is shown from here when it is younger, and refreshed in the background when it is older. */
const PROJECTS_FRESH_MS = 30_000
/** Only the board's own events are asked for. The stream otherwise carries everything every session does, text deltas included. */
export const EVENT_TYPES = "rpc.the-board.updated"
const RETRY_FIRST_MS = 2000
const RETRY_MAX_MS = 30_000
/** The wait after a failed connection: 2 s, then 4, 8, 16, and 30 s from there on. */
export const nextRetryDelay = (previous: number) => Math.min(previous * 2, RETRY_MAX_MS)

const encodeBasic = (password: string) => {
  const bytes = new TextEncoder().encode(`opencode:${password}`)
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return `Basic ${btoa(text)}`
}

export type HttpApi = BoardApi & {
  close(): void
  projects(): Promise<ProjectInfo[]>
  setDirectory(directory: string): void
  directory(): string
  /** Forgets every snapshot and the project list, in memory and in storage. */
  clearCache(): void
}

/**
 * A BoardApi that calls the board plugin's RPC through the OpenCode server's HTTP API
 * (POST /api/rpc/the-board/<method>) and listens for its "updated" events on GET /api/event
 * (asking for the board's events only), and keeps the last board of each project.
 * It uses only fetch, so it works in a browser tab and in Bun.
 */
export function createHttpApi(
  options: HttpApiOptions,
): HttpApi {
  const send = options.fetch ?? fetch
  const base = options.baseUrl.replace(/\/+$/, "")
  let directory = options.directory
  const authorization = options.password === undefined ? undefined : encodeBasic(options.password)
  // Read at each request, so a switch of project applies to every later call.
  const headers = (): Record<string, string> => ({
    ...(authorization ? { authorization } : {}),
    "x-opencode-directory": directory,
  })
  // Cookie sessions need the browser to send the cookie; it does that for the page's own origin.
  const credentials = authorization ? ("omit" as const) : ("same-origin" as const)
  const request = async (url: string, init: RequestInit) => {
    const response = await send(url, { credentials, ...init })
    if (response.status === 401) {
      // Signed out: what was kept of the boards belongs to the account that is gone.
      api.clearCache()
      options.onSignedOut?.()
    }
    return response
  }

  const call = async <T>(method: string, input: unknown = {}): Promise<T> => {
    const response = await request(`${base}/api/rpc/the-board/${method}`, {
      method: "POST",
      headers: { ...headers(), "content-type": "application/json" },
      body: JSON.stringify({ input }),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw new Error(`The board server answered ${response.status} to ${method}${detail ? `: ${detail.slice(0, 200)}` : ""}`)
    }
    const body = (await response.json()) as { output?: T }
    return body.output as T
  }

  const now = options.now ?? Date.now
  const listeners = new Set<() => void>()
  let stream: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = RETRY_FIRST_MS
  let closed = false
  let idle: ReturnType<typeof setTimeout> | undefined

  // The first update goes out at once; the ones that follow within the window become one call at its end. A busy queue
  // announces changes many times a second, and each call is a request for the whole board.
  const coalesceMs = options.coalesceMs ?? 300
  let lastCall = 0
  let pending: ReturnType<typeof setTimeout> | undefined
  const fire = () => {
    lastCall = now()
    pending = undefined
    listeners.forEach((listener) => listener())
  }
  const notify = () => {
    if (coalesceMs <= 0) return fire()
    if (pending) return
    const wait = lastCall + coalesceMs - now()
    if (wait <= 0) return fire()
    pending = setTimeout(fire, wait)
  }

  // The last snapshot of each project, newest use last. Shown at once when a project is opened or the page loads.
  // `hashes` are the versions of the parts that were loaded, which is what `sync` is told so it sends only what differs.
  type Kept = { at: number; snapshot: Snapshot; hashes: Record<string, string> }
  const memory = new Map<string, Kept>()
  const written = new Map<string, string>()
  const valid = (value: unknown): value is Snapshot => {
    const snapshot = value as Snapshot | undefined
    return !!snapshot && Array.isArray(snapshot.tasks) && Array.isArray(snapshot.entries) && Array.isArray(snapshot.questions) && Array.isArray(snapshot.agents) && !!snapshot.queue && Array.isArray(snapshot.queue.jobs)
  }
  try {
    const stored = JSON.parse(options.storage?.getItem(STORE_KEY) ?? "{}") as Record<string, { at?: number; snapshot?: unknown; hashes?: unknown }>
    for (const [where, item] of Object.entries(stored)) {
      if (typeof item?.at !== "number" || now() - item.at >= STORE_MAX_AGE_MS || !valid(item.snapshot)) continue
      const hashes = item.hashes && typeof item.hashes === "object" ? (item.hashes as Record<string, string>) : {}
      memory.set(where, { at: item.at, snapshot: item.snapshot, hashes })
    }
  } catch {}
  let legacy = false
  let writeTimer: ReturnType<typeof setTimeout> | undefined
  const write = () => {
    writeTimer = undefined
    if (!options.storage) return
    // Compared without the times, so a board that has not changed is not written again just because it was fetched again.
    const content = JSON.stringify([...memory].map(([where, item]) => [where, item.snapshot]))
    if (written.get(STORE_KEY) === content) return
    written.set(STORE_KEY, content)
    try {
      options.storage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(memory)))
    } catch {}
  }
  // Serializing every kept board is not free and the board changes all the time (the load figures), so it is done at most
  // every couple of seconds, and the last state is what is on disk when the page goes quiet.
  const persist = () => {
    const delay = options.persistMs ?? 2000
    if (delay <= 0) return write()
    writeTimer ??= setTimeout(write, delay)
  }
  const remember = (where: string, snapshot: Snapshot, hashes: Record<string, string> = {}) => {
    memory.delete(where)
    memory.set(where, { at: now(), snapshot, hashes })
    while (memory.size > STORE_MAX_PROJECTS) memory.delete(memory.keys().next().value!)
    persist()
  }

  let projectCache: { at: number; rows: ProjectInfo[] } | undefined
  let projectRequest: Promise<ProjectInfo[]> | undefined
  const fetchProjects = () =>
    (projectRequest ??= (async () => {
      try {
        const response = await request(`${base}/api/project`, { headers: headers() })
        if (!response.ok) throw new Error(`The server answered ${response.status} to the project list`)
        const rows = (await response.json()) as { id?: string; canonical?: string; time?: { active?: number } }[]
        // The server lists a project once per worktree or alias; keep the most recently active of each directory.
        const byDirectory = new Map<string, ProjectInfo>()
        for (const row of rows) {
          if (!row.canonical) continue
          const active = row.time?.active ?? 0
          const known = byDirectory.get(row.canonical)
          if (known && known.active >= active) continue
          byDirectory.set(row.canonical, { id: row.id ?? "", directory: row.canonical, name: row.canonical.split(/[\\/]/).filter(Boolean).at(-1) ?? "/", active })
        }
        const result = [...byDirectory.values()].sort((a, b) => b.active - a.active)
        projectCache = { at: now(), rows: result }
        return result
      } finally {
        projectRequest = undefined
      }
    })())

  // One shared event stream for every listener, reopened after a drop. Events carry no replay, so a reconnect
  // also tells listeners to reload.
  const connect = async () => {
    stream = new AbortController()
    try {
      const response = await request(`${base}/api/event?types=${EVENT_TYPES}`, {
        headers: { ...headers(), accept: "text/event-stream" },
        signal: stream.signal,
      })
      if (!response.ok || !response.body) throw new Error(`event stream answered ${response.status}`)
      retryDelay = RETRY_FIRST_MS
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ""
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += value
        for (let split = buffer.indexOf("\n\n"); split >= 0; split = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, split)
          buffer = buffer.slice(split + 2)
          const line = block.split("\n").find((entry) => entry.startsWith("data:"))
          if (!line) continue
          let event: { type?: string; location?: { directory?: string } }
          try {
            event = JSON.parse(line.slice(5).trim())
          } catch {
            continue
          }
          // The stream carries every project's events; plugin events name their project in `location`.
          if (event.type === "rpc.the-board.updated" && event.location?.directory && event.location.directory !== directory) continue
          if (event.type === "server.connected" || event.type === "rpc.the-board.updated") notify()
        }
      }
    } catch {
      // fall through to the retry below
    }
    // A server that is down is asked again after 2 s, then 4, 8 ... up to 30 s, not every 2 s for ever.
    if (!closed && listeners.size > 0) {
      retry = setTimeout(() => void connect(), retryDelay)
      retryDelay = nextRetryDelay(retryDelay)
    }
  }

  const api: HttpApi = {
    directory: () => directory,
    setDirectory(next) {
      directory = next
    },
    // The switcher opens at once from the last list; an old one is refreshed in the background for the next time.
    async projects() {
      if (!projectCache) return fetchProjects()
      if (now() - projectCache.at >= PROJECTS_FRESH_MS) void fetchProjects().catch(() => undefined)
      return projectCache.rows
    },
    cached: (where = directory) => memory.get(where)?.snapshot,
    async list(tab) {
      // The project the answer belongs to is the one this request was sent for, even if the page has moved on since.
      const where = directory
      // A server that does not know `sync` yet (an older plugin) is asked for the whole board, as before.
      if (!legacy) {
        const want = tabParts(tab)
        const held = memory.get(where)
        const have: Record<string, string> = {}
        for (const part of want) if (held?.hashes[part]) have[part] = held.hashes[part]!
        let answer: { changed?: Partial<Record<Part, { hash: string; data: unknown }>> } | undefined
        try {
          answer = await call<typeof answer>("sync", { have, want })
        } catch (error) {
          if (!/method_not_found|Unknown RPC method/.test(error instanceof Error ? error.message : "")) throw error
        }
        if (answer && typeof answer.changed === "object" && answer.changed) {
          // What the answer changes goes onto what is kept now, not what was kept when the request left: another answer may have come in between.
          const current = memory.get(where)
          const hashes = { ...(current?.hashes ?? {}) }
          const parts: Record<string, unknown> = {}
          for (const [name, piece] of Object.entries(answer.changed)) {
            if (!piece) continue
            parts[name] = piece.data
            hashes[name] = piece.hash
          }
          const base = current?.snapshot ?? emptySnapshot
          const snapshot = Object.keys(parts).length === 0 ? base : mergeParts(base, parts as Partial<Parts>)
          remember(where, snapshot, hashes)
          return snapshot
        }
        legacy = true
      }
      const snapshot = await call<Snapshot>("list")
      remember(where, snapshot)
      return snapshot
    },
    clearCache() {
      memory.clear()
      written.clear()
      projectCache = undefined
      try {
        options.storage?.removeItem(STORE_KEY)
      } catch {}
    },
    accounts: () => call("accounts"),
    projectAccounts: (input) => call("projectAccounts", input),
    addAccount: (input) => call("addAccount", input),
    removeAccount: (input) => call("removeAccount", input),
    setDefaultAccount: (input) => call("setDefaultAccount", input),
    pinAccount: (input) => call("pinAccount", input),
    importable: (input) => call("importable", input),
    importAccount: (input) => call("importAccount", input),
    remove: (input) => call("remove", input),
    answer: (input) => call("answer", input),
    dismiss: (input) => call("dismiss", input),
    archive: (input) => call("archive", input),
    deleteTask: (input) => call("deleteTask", input),
    btw: (input) => call("btw", input),
    onUpdated(listener) {
      listeners.add(listener)
      if (idle) clearTimeout(idle)
      idle = undefined
      if (listeners.size === 1 && !stream) void connect()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        // The view unsubscribes and subscribes again when the project changes. Keeping the stream a moment means that costs no reconnect.
        idle = setTimeout(() => {
          if (listeners.size > 0) return
          stream?.abort()
          stream = undefined
          if (retry) clearTimeout(retry)
        }, options.graceMs ?? 1000)
      }
    },
    close() {
      closed = true
      if (idle) clearTimeout(idle)
      if (pending) clearTimeout(pending)
      if (writeTimer) {
        clearTimeout(writeTimer)
        write()
      }
      stream?.abort()
      if (retry) clearTimeout(retry)
    },
  }
  return api
}
