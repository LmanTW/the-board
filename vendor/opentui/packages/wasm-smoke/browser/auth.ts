// Login sessions for the page server. The browser never holds the OpenCode password: it posts it once to /login,
// the server checks it against the OpenCode server, keeps it in memory under a random session id, and the browser
// keeps only that id in an HttpOnly cookie. The server adds the Authorization header when it forwards a request.

export const COOKIE = "board_session"

export interface Session {
  /** The OpenCode password, held in memory only. */
  password: string
  expires: number
}

export interface AuthOptions {
  /** Checks a password against the OpenCode server. */
  verify(password: string): Promise<boolean>
  /** How long a session lasts without use, in milliseconds. */
  ttl?: number
  /** Wrong passwords allowed per client within `window` before it is locked out. */
  attempts?: number
  window?: number
  now?: () => number
}

const bytesToHex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")

export function createAuth(options: AuthOptions) {
  const ttl = options.ttl ?? 12 * 60 * 60 * 1000
  const attempts = options.attempts ?? 5
  const window = options.window ?? 10 * 60 * 1000
  const now = options.now ?? Date.now
  const sessions = new Map<string, Session>()
  const failures = new Map<string, number[]>()

  const recent = (client: string) => {
    const kept = (failures.get(client) ?? []).filter((at) => now() - at < window)
    if (kept.length > 0) failures.set(client, kept)
    else failures.delete(client)
    return kept
  }

  const sweep = () => {
    for (const [id, session] of sessions) if (session.expires <= now()) sessions.delete(id)
  }

  return {
    /** Seconds the client must wait before trying again, or 0 when it may try. */
    lockedFor(client: string) {
      const tries = recent(client)
      if (tries.length < attempts) return 0
      return Math.max(1, Math.ceil((tries[0]! + window - now()) / 1000))
    },

    /** Returns a new session id for a right password, or undefined for a wrong one. */
    async login(client: string, password: string) {
      if (this.lockedFor(client) > 0) return undefined
      let ok = false
      try {
        ok = password.length > 0 && (await options.verify(password))
      } catch {
        ok = false
      }
      if (!ok) {
        failures.set(client, [...recent(client), now()])
        return undefined
      }
      failures.delete(client)
      sweep()
      const id = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
      sessions.set(id, { password, expires: now() + ttl })
      return id
    },

    /** The session behind a cookie header, refreshed on use, or undefined. */
    session(cookieHeader: string | null) {
      const id = cookieHeader
        ?.split(";")
        .map((part) => part.trim().split("="))
        .find(([name]) => name === COOKIE)?.[1]
      if (!id) return undefined
      const session = sessions.get(id)
      if (!session) return undefined
      if (session.expires <= now()) {
        sessions.delete(id)
        return undefined
      }
      session.expires = now() + ttl
      return session
    },

    logout(cookieHeader: string | null) {
      const id = cookieHeader
        ?.split(";")
        .map((part) => part.trim().split("="))
        .find(([name]) => name === COOKIE)?.[1]
      if (id) sessions.delete(id)
    },

    /** Drops every session, for a restart of the OpenCode password or a manual flush. */
    clear() {
      sessions.clear()
    },

    get size() {
      return sessions.size
    },
  }
}

export type Auth = ReturnType<typeof createAuth>

/** Builds the Set-Cookie header. `secure` should be true when the page is served over HTTPS. */
export function sessionCookie(id: string, options: { maxAgeSeconds: number; secure: boolean }) {
  return [
    `${COOKIE}=${id}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${options.maxAgeSeconds}`,
    ...(options.secure ? ["Secure"] : []),
  ].join("; ")
}

export const clearedCookie = (secure: boolean) =>
  [`${COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0", ...(secure ? ["Secure"] : [])].join("; ")

/**
 * True when a state-changing request comes from this page and not from another site. Browsers send Origin on
 * POST; a request without one comes from a script or curl, which the session cookie alone does not authorise.
 */
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin")
  if (!origin) return false
  const host = request.headers.get("host")
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export const loginPage = (message = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>The board: sign in</title>
<style>
  html,body{height:100%;margin:0;background:#1e1e1e;color:#d4d4d4;font:14px/1.4 ui-monospace,Menlo,Consolas,monospace}
  main{min-height:100%;display:flex;align-items:center;justify-content:center}
  form{width:min(92vw,360px);border:1px solid #555;border-radius:8px;padding:22px;background:#252526}
  h1{margin:0 0 4px;font-size:16px;color:#4fc3f7}
  p{margin:0 0 14px;color:#808080;font-size:12px}
  input{box-sizing:border-box;width:100%;padding:9px;background:#1e1e1e;color:#d4d4d4;border:1px solid #555;border-radius:4px;font:inherit}
  input:focus{outline:none;border-color:#4fc3f7}
  button{margin-top:14px;width:100%;padding:9px;background:#264f78;color:#fff;border:0;border-radius:4px;font:inherit;cursor:pointer}
  button:hover{background:#2f6396}
  .error{margin:12px 0 0;color:#f26d6d;font-size:12px}
</style></head>
<body><main>
<form method="post" action="/login" autocomplete="on">
  <h1>The board</h1>
  <p>Sign in with the OpenCode server password.</p>
  <input id="password" name="password" type="password" aria-label="Password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>${message ? `
  <div class="error" role="alert">${message.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)}</div>` : ""}
</form>
</main></body></html>`
