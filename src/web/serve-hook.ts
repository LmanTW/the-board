import { stat, readFile } from "node:fs/promises"
import { join } from "node:path"
import http from "node:http"
import { createHash } from "node:crypto"
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib"
import { promisify } from "node:util"

/**
 * Serves the web board from the port the OpenCode server already listens on, under /api/board, with OpenCode's own
 * authentication.
 *
 * OpenCode gives a plugin no way to add HTTP routes, but a server plugin runs inside the server process, whose
 * listener is a node:http server. This wraps `http.Server.prototype.emit` once, answers "request" events for
 * /api/board itself, and hands every other request to the original listener untouched. OpenCode's own auth only guards
 * its API routes, so a request for anything but the public page is let through only when the server accepts the same
 * credentials for GET /api/info: the plugin forwards the Authorization header, the `auth_token` query value and the
 * session cookie, and never sees the password. The page itself (shell, script, wasm) carries no data and is served
 * without a sign-in; it signs in over OpenCode's API, with the cookie or one in-page password prompt.
 *
 * The wrapper is installed once per process and survives plugin reloads: every load registers its handler and the
 * newest one answers. Disposing the last handler turns /api/board back into an ordinary (unrouted) path.
 */

const STATE = Symbol.for("the-board.http-route")

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => boolean

interface State {
  handlers: Map<object, Handler>
  current: Handler | undefined
}

export interface BoardRouteOptions {
  /** The folder with bundle.js and opentui.wasm (see scripts/build-web.sh). */
  dir: string
  /**
   * The path the board lives under. Defaults to /api/board, and it has to stay under /api: OpenCode's web app installs
   * a service worker that answers every page navigation with its own app shell, except paths under /api, /auth and
   * /_assets. A browser that has opened the app once never sends another path to the server (the app then shows
   * "Unrecognised route!").
   */
  prefix?: string
  /** Other paths that redirect to the board, for browsers that reach the server. Defaults to /board. */
  aliases?: string[]
}

/**
 * The only files the route serves, by name. Nothing is looked up from the request path. `open` files are the page
 * itself: code and no data, like OpenCode's own app shell, which it also serves to anyone. They are served without a
 * sign-in because a signed-in browser tab need not send credentials with a page load (OpenCode's web app keeps a
 * password or `auth_token` in memory and sends it from JavaScript), and a refusal would show the browser's own
 * username and password dialog. Everything the page reads goes through OpenCode's API, which checks credentials.
 */
const FILES: Record<string, { type: string; compress: boolean; open: boolean }> = {
  "bundle.js": { type: "text/javascript; charset=utf-8", compress: true, open: true },
  "bundle.js.map": { type: "application/json; charset=utf-8", compress: true, open: false },
  "opentui.wasm": { type: "application/wasm", compress: true, open: true },
  // The page's monospace font (see web/fonts/LICENSE-OFL.txt), so it looks the same on every system. WOFF2 is already
  // compressed. Fonts are part of the page, like the script: no data, and a font file cannot carry a sign-in.
  "fonts/commit-mono-400.woff2": { type: "font/woff2", compress: false, open: true },
  "fonts/commit-mono-700.woff2": { type: "font/woff2", compress: false, open: true },
  "fonts/LICENSE-OFL.txt": { type: "text/plain; charset=utf-8", compress: true, open: true },
}

/** The font the page draws with. A name of our own, so a font of the same name on the system is never picked instead. */
export const BOARD_FONT = "Board Mono"

/**
 * The files the page names with a version (`?v=`), so the browser may keep them for good. All of them carry the same
 * version, a hash of the lot: the script fetches the wasm with its own version, so the two have to agree, and the page is
 * rewritten whenever any of them changes anyway.
 */
const VERSIONED = ["bundle.js", "opentui.wasm", "fonts/commit-mono-400.woff2", "fonts/commit-mono-700.woff2"]

/** The versions of VERSIONED by file name, when known. A name without one is requested plainly and revalidated each time. */
export type Versions = Partial<Record<string, string>>

const versionOf = (parts: string[]) => createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 10)

const fontCss = (v: (name: string) => string) =>
  [
    ["400", "normal"],
    ["700", "bold"],
  ]
    .map(([weight]) => `@font-face{font-family:"${BOARD_FONT}";font-weight:${weight};font-style:normal;font-display:block;src:url("${v(`fonts/commit-mono-${weight}.woff2`)}") format("woff2")}`)
    .join("")

/** The page's own colors, for the first frame and for what is not drawn in cells. The script sets `data-scheme` and the board's palette from the browser's setting. */
export const PAGE_CSS =
  `:root{--board-bg:#080808;--board-muted:#808080}@media (prefers-color-scheme:light){:root{--board-bg:#ffffff;--board-muted:#6b6b6b}}` +
  `:root[data-scheme=dark]{--board-bg:#080808;--board-muted:#808080}:root[data-scheme=light]{--board-bg:#ffffff;--board-muted:#6b6b6b}` +
  `html,body{background:var(--board-bg)}`

const compress = promisify(gzip)
const compressBrotli = promisify(brotliCompress)

/** Compressed copies by file and version, kept for the life of the process: a plugin reload does not pay for them again. */
const PACKED = Symbol.for("the-board.packed-files")
type Packed = { gzip?: Buffer; br?: Buffer; started?: boolean }
const packedFiles = () => {
  const globals = globalThis as unknown as Record<symbol, Map<string, Packed> | undefined>
  return (globals[PACKED] ??= new Map())
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
}

export function boardPage(base: string, versions: Versions = {}) {
  const v = (name: string) => (versions[name] ? `${name}?v=${versions[name]}` : name)
  return (
    `<!doctype html><meta charset="utf-8"><title>The Board</title>` +
    // Without this a phone lays the page out 980 px wide and shrinks it to fit, which makes the text tiny.
    `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">` +
    // The browser draws form controls, scrollbars and the page's first frame to match; the board's own colors take over from there.
    `<meta name="color-scheme" content="dark light">` +
    `<style>${fontCss(v)}${PAGE_CSS}</style>` +
    `<link rel="preload" as="font" type="font/woff2" crossorigin href="${base}${v("fonts/commit-mono-400.woff2")}">` +
    // The script fetches the wasm when it starts; asking for it here lets the two download side by side.
    `<link rel="preload" as="fetch" type="application/wasm" crossorigin href="${base}${v("opentui.wasm")}">` +
    `<body data-board-base="${base}" data-board-font="${BOARD_FONT}" style="margin:0;overflow:hidden;overscroll-behavior:none;touch-action:none;-webkit-text-size-adjust:100%">` +
    `<div id="terminal" style="position:fixed;inset:0"></div>` +
    `<pre id="result" style="position:fixed;left:8px;bottom:4px;margin:0;color:var(--board-muted);font:12px ${BOARD_FONT},monospace">loading</pre>` +
    `<script type="module" src="${base}${v("bundle.js")}"></script>`
  )
}

/** The address a request arrived on, so the check reaches the listener even when it is not bound to loopback. */
function localOrigin(request: http.IncomingMessage) {
  const port = request.socket.localPort
  let address = request.socket.localAddress ?? "127.0.0.1"
  address = address.replace(/^::ffff:/, "")
  if (address === "::" || address === "0.0.0.0" || address === "") address = "127.0.0.1"
  if (address.includes(":")) address = `[${address}]`
  return `http://${address}:${port}`
}

/** True when the OpenCode server itself accepts the request's credentials. */
export async function isAuthorized(request: http.IncomingMessage, send: typeof fetch = fetch) {
  const url = new URL(request.url ?? "/", "http://localhost")
  const headers: Record<string, string> = {}
  if (request.headers.host) headers.host = request.headers.host
  for (const name of ["authorization", "cookie", "origin", "sec-fetch-mode"] as const) {
    const value = request.headers[name]
    if (typeof value === "string") headers[name] = value
  }
  const token = url.searchParams.get("auth_token")
  const target = `${localOrigin(request)}/api/info${token ? `?auth_token=${encodeURIComponent(token)}` : ""}`
  const response = await send(target, { headers, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
  // A body is never read; release the connection.
  void response?.body?.cancel().catch(() => undefined)
  return response?.status === 200
}

interface Cached {
  mtimeMs: number
  size: number
  raw: Buffer
  /** A short hash of the content: the file's version in the page's URLs. */
  version: string
  packed: Packed
}

function createHandler(options: BoardRouteOptions): Handler {
  const prefix = (options.prefix ?? "/api/board").replace(/\/+$/, "")
  const base = `${prefix}/`
  const aliases = (options.aliases ?? ["/board"]).map((alias) => alias.replace(/\/+$/, ""))
  const cache = new Map<string, Cached>()

  const send = (
    response: http.ServerResponse,
    status: number,
    headers: Record<string, string | number>,
    body?: string | Buffer,
  ) => {
    if (response.headersSent) return response.end()
    response.writeHead(status, { ...SECURITY_HEADERS, ...headers })
    response.end(body)
  }

  /** The file as it is on disk now, read again only when it changes. Starts packing the compressible ones in the background. */
  const entryOf = async (name: string) => {
    const info = await stat(join(options.dir, name)).catch(() => undefined)
    if (!info?.isFile()) return undefined
    let entry = cache.get(name)
    if (!entry || entry.mtimeMs !== info.mtimeMs || entry.size !== info.size) {
      const raw = await readFile(join(options.dir, name))
      const version = createHash("sha1").update(raw).digest("hex").slice(0, 10)
      const key = `${name}:${version}`
      const shared = packedFiles()
      const packed = shared.get(key) ?? {}
      shared.set(key, packed)
      entry = { mtimeMs: info.mtimeMs, size: info.size, raw, version, packed }
      cache.set(name, entry)
      if (FILES[name]!.compress && FILES[name]!.open) void pack(entry)
    }
    return entry
  }

  /**
   * Brotli at its best setting takes seconds, so it is done once, off the main thread, as soon as the file is known: by the time
   * a browser asks, the smaller copy is ready. Until then (and for a browser without brotli) the answer is gzip.
   */
  const pack = async (entry: Cached) => {
    if (entry.packed.started) return
    entry.packed.started = true
    try {
      entry.packed.gzip ??= await compress(entry.raw, { level: 9 })
      entry.packed.br ??= await compressBrotli(entry.raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: entry.raw.length } })
    } catch {
      entry.packed.started = false
    }
  }

  /** The version of the build: of the files the page names, or undefined when one of them is missing. */
  const buildVersion = async () => {
    const parts: string[] = []
    for (const name of VERSIONED) {
      const entry = await entryOf(name)
      if (!entry) return undefined
      parts.push(entry.version)
    }
    return versionOf(parts)
  }

  const file = async (request: http.IncomingMessage, response: http.ServerResponse, name: string, asked: string | null) => {
    const meta = FILES[name]!
    const entry = await entryOf(name)
    if (!entry) return send(response, 404, { "content-type": "text/plain", "cache-control": "no-store" }, "not found\n")
    const etag = `W/"${entry.version}"`
    // A request that names the current version (the page does) can never get anything else, so the browser may keep it for
    // good. Without the version, or with an old one, it asks again each time and the ETag keeps that cheap.
    const forever = asked !== null && VERSIONED.includes(name) && asked === (await buildVersion())
    const headers: Record<string, string | number> = {
      "content-type": meta.type,
      "cache-control": forever ? "public, max-age=31536000, immutable" : "no-cache",
      etag,
      vary: "accept-encoding",
    }
    if (request.headers["if-none-match"] === etag) return send(response, 304, headers)
    let body = entry.raw
    const accepted = String(request.headers["accept-encoding"] ?? "")
    if (meta.compress && /\bbr\b/.test(accepted) && entry.packed.br) {
      body = entry.packed.br
      headers["content-encoding"] = "br"
    } else if (meta.compress && /\bgzip\b/.test(accepted)) {
      entry.packed.gzip ??= await compress(entry.raw, { level: 9 })
      body = entry.packed.gzip
      headers["content-encoding"] = "gzip"
    }
    headers["content-length"] = body.length
    return send(response, 200, headers, request.method === "HEAD" ? undefined : body)
  }

  const answer = async (request: http.IncomingMessage, response: http.ServerResponse, url: URL) => {
    const pathname = url.pathname
    if (request.method !== "GET" && request.method !== "HEAD") return send(response, 405, { allow: "GET, HEAD", "content-type": "text/plain" }, "method not allowed\n")
    const name = pathname.slice(base.length)
    const open = name === "" || name === "index.html" || (Object.hasOwn(FILES, name) && FILES[name]!.open)
    // The page signs in by itself (see boardPage), so a refusal never carries the Basic challenge: that would only
    // make the browser show its own dialog. Anything not part of the public page needs OpenCode's credentials.
    if (!open && !(await isAuthorized(request))) {
      return send(response, 401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }, "Authentication required\n")
    }
    if (name === "" || name === "index.html") {
      const version = await buildVersion()
      const versions: Versions = version ? Object.fromEntries(VERSIONED.map((name) => [name, version])) : {}
      const body = boardPage(base, versions)
      return send(response, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(body) }, request.method === "HEAD" ? undefined : body)
    }
    if (Object.hasOwn(FILES, name)) return file(request, response, name, url.searchParams.get("v"))
    return send(response, 404, { "content-type": "text/plain", "cache-control": "no-store" }, "not found\n")
  }

  return (request, response) => {
    let url: URL
    try {
      url = new URL(request.url ?? "/", "http://localhost")
    } catch {
      return false
    }
    const pathname = url.pathname
    if (pathname === prefix) {
      // Relative file names in the page need the trailing slash. A redirect reveals nothing, so it needs no sign-in.
      send(response, 308, { location: base + url.search, "content-type": "text/plain", "cache-control": "no-store" }, "")
      return true
    }
    // A browser the service worker does not control lands here: send it to the board's real address.
    if (aliases.some((alias) => pathname === alias || pathname.startsWith(alias + "/"))) {
      send(response, 308, { location: base + url.search, "content-type": "text/plain", "cache-control": "no-store" }, "")
      return true
    }
    if (!pathname.startsWith(base)) return false
    void answer(request, response, url).catch((error) => {
      console.error("the-board: board request failed:", error instanceof Error ? error.message : error)
      send(response, 500, { "content-type": "text/plain", "cache-control": "no-store" }, "internal error\n")
    })
    return true
  }
}

/** Installs the /board route on the server's listener. Returns a function that removes this registration. */
export function installBoardRoute(options: BoardRouteOptions) {
  const globals = globalThis as unknown as Record<symbol, State | undefined>
  let state = globals[STATE]
  if (!state) {
    const created: State = { handlers: new Map(), current: undefined }
    state = created
    globals[STATE] = created
    const proto = http.Server.prototype as unknown as { emit: (...args: unknown[]) => boolean }
    const original = proto.emit
    proto.emit = function (this: unknown, event: unknown, request: unknown, response: unknown, ...rest: unknown[]) {
      if (event === "request") {
        try {
          if (created.current?.(request as http.IncomingMessage, response as http.ServerResponse)) return true
        } catch (error) {
          // This wrapper sits in front of every request the server gets: a fault here must never stop OpenCode's own routes.
          console.error("the-board: board route failed:", error instanceof Error ? error.message : error)
        }
      }
      return original.call(this, event, request, response, ...rest)
    }
  }
  const owner = {}
  const registered = state
  registered.handlers.set(owner, createHandler(options))
  registered.current = [...registered.handlers.values()].at(-1)
  return {
    dispose() {
      registered.handlers.delete(owner)
      registered.current = [...registered.handlers.values()].at(-1)
    },
  }
}
