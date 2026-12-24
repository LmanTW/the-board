// Server for the board page: a login page, static files, and a narrow proxy to a local OpenCode server.
// Usage: HOST=0.0.0.0 UPSTREAM=http://127.0.0.1:49374 bun browser/serve.ts <dir> <port> [script]
//
// The OpenCode server stays on loopback. Nothing but the login page is served without a session. After signing
// in, the browser holds only an HttpOnly cookie; this server keeps the OpenCode password in memory and adds the
// Authorization header itself. It forwards only what the board uses:
//   POST /api/rpc/the-board/<method>   the board's RPC
//   GET  /api/event                    the server-sent event stream
//   GET  /api/project                  the project list, for the project switcher (read-only)
//
// Set SECURE_COOKIES=1 when this server sits behind HTTPS, so the cookie is marked Secure.
import { resolve, sep } from "node:path"
import { clearedCookie, createAuth, loginPage, sameOrigin, sessionCookie } from "./auth.ts"

const [dir, port, script = "bundle.js"] = process.argv.slice(2)
const root = resolve(dir ?? ".")
const host = process.env.HOST ?? "127.0.0.1"
const upstream = (process.env.UPSTREAM ?? "http://127.0.0.1:49374").replace(/\/+$/, "")
const secure = process.env.SECURE_COOKIES === "1"
const wasm = resolve(import.meta.dir, "../../native/lib/wasm/opentui.wasm")
const ghosttyWasm = resolve(import.meta.dir, "../node_modules/ghostty-web/ghostty-vt.wasm")
const SESSION_SECONDS = 12 * 60 * 60

const basic = (password: string) => `Basic ${btoa(unescape(encodeURIComponent(`opencode:${password}`)))}`

const auth = createAuth({
  ttl: SESSION_SECONDS * 1000,
  // A password is right when the OpenCode server accepts it for a harmless read.
  async verify(password) {
    const response = await fetch(`${upstream}/api/info`, { headers: { authorization: basic(password) } })
    return response.status === 200
  },
})

const FORWARDED = ["content-type", "accept", "x-opencode-directory"]

async function proxy(request: Request, path: string, password: string) {
  const headers = new Headers({ authorization: basic(password) })
  for (const name of FORWARDED) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  try {
    const response = await fetch(upstream + path, {
      method: request.method,
      headers,
      body: request.method === "POST" ? await request.arrayBuffer() : undefined,
      signal: request.signal,
    })
    const out = new Headers()
    for (const name of ["content-type", "cache-control"]) {
      const value = response.headers.get(name)
      if (value) out.set(name, value)
    }
    // The OpenCode server answers 401 when its password changed: end this session so the page asks again.
    if (response.status === 401) out.set("set-cookie", clearedCookie(secure))
    return new Response(response.body, { status: response.status, headers: out })
  } catch {
    return new Response("The OpenCode server is not reachable from the page server.", { status: 502 })
  }
}

// One line per sign-in attempt, never the password, so a failure can be traced afterwards.
const note = (client: string, outcome: string, extra = "") =>
  console.log(`${new Date().toISOString()} login ${outcome} from ${client}${extra ? ` (${extra})` : ""}`)

const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // "no-referrer" would also hide the Origin of a same-origin form post (browsers send "null"), which the login
      // check needs. This policy sends it to this site and nothing to any other.
      "referrer-policy": "same-origin",
      "x-frame-options": "DENY",
      ...extra,
    },
  })

const boardPage = `<!doctype html><meta charset="utf-8"><title>The Board</title><style>@font-face{font-family:"Board Mono";font-weight:400;font-display:block;src:url("/fonts/commit-mono-400.woff2") format("woff2")}@font-face{font-family:"Board Mono";font-weight:700;font-display:block;src:url("/fonts/commit-mono-700.woff2") format("woff2")}</style><body data-board-font="Board Mono" style="margin:0;background:#0a0a0a;overflow:hidden"><div id="terminal" style="position:fixed;inset:0"></div><pre id="result" style="position:fixed;left:8px;bottom:4px;margin:0;color:#888;font:12px monospace">loading</pre><script type="module" src="/${script}"></script>`

const server = Bun.serve({
  port: Number(port ?? 8123),
  hostname: host,
  // The event stream is long-lived; do not cut idle connections.
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname
    const cookie = request.headers.get("cookie")
    const clientAddress = server.requestIP(request)?.address ?? "unknown"

    if (path === "/login") {
      if (request.method === "GET") return html(loginPage())
      if (request.method !== "POST") return new Response("method not allowed", { status: 405 })
      if (!sameOrigin(request)) {
        note(clientAddress, "refused: origin", `Origin ${request.headers.get("origin") ?? "none"}, Host ${request.headers.get("host") ?? "none"}`)
        return html(loginPage("That request did not come from this page."), 403)
      }
      const wait = auth.lockedFor(clientAddress)
      if (wait > 0) {
        note(clientAddress, "refused: locked out", `${wait}s left`)
        return html(loginPage(`Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minute(s).`), 429, { "retry-after": String(wait) })
      }
      const form = await request.formData().catch(() => null)
      const password = String(form?.get("password") ?? "")
      const id = await auth.login(clientAddress, password)
      if (!id) {
        const locked = auth.lockedFor(clientAddress)
        // Length and edge whitespace only: enough to spot a pasted trailing space without revealing the password.
        note(clientAddress, locked > 0 ? "wrong, now locked out" : "wrong password", `${password.length} chars${password !== password.trim() ? ", has leading or trailing whitespace" : ""}`)
        return html(loginPage(locked > 0 ? "Too many wrong passwords. Try again later." : "That password was not accepted."), 401)
      }
      note(clientAddress, "ok")
      return new Response(null, {
        status: 303,
        headers: { location: "/", "set-cookie": sessionCookie(id, { maxAgeSeconds: SESSION_SECONDS, secure }), "cache-control": "no-store" },
      })
    }

    if (path === "/logout") {
      if (request.method !== "POST" || !sameOrigin(request)) return new Response("method not allowed", { status: 405 })
      auth.logout(cookie)
      return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": clearedCookie(secure) } })
    }

    // Everything else needs a session. The page itself sends a browser to the login form; calls get a plain 401.
    const session = auth.session(cookie)
    const isApi = path.startsWith("/api/")
    if (!session) {
      if (isApi) return new Response("sign in first", { status: 401, headers: { "cache-control": "no-store" } })
      return new Response(null, { status: 303, headers: { location: "/login", "cache-control": "no-store" } })
    }

    if (isApi) {
      // A state-changing call must come from this page, so another site cannot make the browser send it.
      if (request.method === "POST" && !sameOrigin(request)) return new Response("cross-site request refused", { status: 403 })
      if (request.method === "POST" && /^\/api\/rpc\/the-board\/[a-zA-Z]+$/.test(path)) return proxy(request, path, session.password)
      if (request.method === "GET" && (path === "/api/event" || path === "/api/project")) return proxy(request, path, session.password)
      return new Response("not found", { status: 404 })
    }

    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 })
    if (path === "/ghostty-vt.wasm") return new Response(Bun.file(ghosttyWasm), { headers: { "content-type": "application/wasm" } })
    const font = path.match(/^\/fonts\/(commit-mono-(?:400|700)\.woff2)$/)
    if (font) return new Response(Bun.file(resolve(dir, "fonts", font[1])), { headers: { "content-type": "font/woff2" } })
    if (path === "/opentui.wasm") return new Response(Bun.file(wasm), { headers: { "content-type": "application/wasm" } })
    if (path === "/" || path === "/index.html") return html(boardPage)
    const file = resolve(root, "." + decodeURIComponent(path))
    // Never leave the served folder, whatever the path says.
    if (file !== root && !file.startsWith(root + sep)) return new Response("not found", { status: 404 })
    const served = Bun.file(file)
    return (await served.exists()) ? new Response(served) : new Response("not found", { status: 404 })
  },
})
console.log(`serving ${root} on http://${host}:${server.port}, proxying the board API to ${upstream}${secure ? " (secure cookies)" : ""}`)
