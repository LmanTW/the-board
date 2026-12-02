import type { Snapshot } from "../board.js"
import type { BoardApi } from "../view/host.js"

export interface ProjectInfo {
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
}

const encodeBasic = (password: string) => {
  const bytes = new TextEncoder().encode(`opencode:${password}`)
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return `Basic ${btoa(text)}`
}

/**
 * A BoardApi that calls the board plugin's RPC through the OpenCode server's HTTP API
 * (POST /api/rpc/the-board/<method>) and listens for its "updated" events on GET /api/event.
 * It uses only fetch, so it works in a browser tab and in Bun.
 */
export function createHttpApi(
  options: HttpApiOptions,
): BoardApi & { close(): void; projects(): Promise<ProjectInfo[]>; setDirectory(directory: string): void; directory(): string } {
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
    if (response.status === 401) options.onSignedOut?.()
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

  const listeners = new Set<() => void>()
  let stream: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let closed = false

  // One shared event stream for every listener, reopened after a drop. Events carry no replay, so a reconnect
  // also tells listeners to reload.
  const connect = async () => {
    stream = new AbortController()
    try {
      const response = await request(`${base}/api/event`, {
        headers: { ...headers(), accept: "text/event-stream" },
        signal: stream.signal,
      })
      if (!response.ok || !response.body) throw new Error(`event stream answered ${response.status}`)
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
          if (event.type === "server.connected" || event.type === "rpc.the-board.updated") listeners.forEach((listener) => listener())
        }
      }
    } catch {
      // fall through to the retry below
    }
    if (!closed && listeners.size > 0) retry = setTimeout(() => void connect(), 2000)
  }

  return {
    directory: () => directory,
    setDirectory(next) {
      directory = next
    },
    async projects() {
      const response = await request(`${base}/api/project`, { headers: headers() })
      if (!response.ok) throw new Error(`The server answered ${response.status} to the project list`)
      const rows = (await response.json()) as { canonical?: string; time?: { active?: number } }[]
      // The server lists a project once per worktree or alias; keep the most recently active of each directory.
      const byDirectory = new Map<string, ProjectInfo>()
      for (const row of rows) {
        if (!row.canonical) continue
        const active = row.time?.active ?? 0
        const known = byDirectory.get(row.canonical)
        if (known && known.active >= active) continue
        byDirectory.set(row.canonical, { directory: row.canonical, name: row.canonical.split("/").filter(Boolean).at(-1) ?? "/", active })
      }
      return [...byDirectory.values()].sort((a, b) => b.active - a.active)
    },
    list: () => call<Snapshot>("list"),
    remove: (input) => call("remove", input),
    answer: (input) => call("answer", input),
    dismiss: (input) => call("dismiss", input),
    archive: (input) => call("archive", input),
    deleteTask: (input) => call("deleteTask", input),
    btw: (input) => call("btw", input),
    onUpdated(listener) {
      listeners.add(listener)
      if (listeners.size === 1 && !stream) void connect()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          stream?.abort()
          stream = undefined
          if (retry) clearTimeout(retry)
        }
      }
    },
    close() {
      closed = true
      stream?.abort()
      if (retry) clearTimeout(retry)
    },
  }
}
