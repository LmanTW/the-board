import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import http from "node:http"
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { installBoardRoute, boardPage } from "../src/web/serve-hook.js"

// A stand-in for the OpenCode server: /api/info answers 200 only for the right Basic credentials, an auth_token
// query value or the right session cookie, like the real one. Everything else is "OpenCode's own" 404 route.
const PASSWORD = "secret"
const basic = (password: string) => `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`

let server: http.Server
let base: string
let dir: string
let route: { dispose(): void }

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "board-route-"))
  await writeFile(join(dir, "bundle.js"), "console.log('board')")
  await writeFile(join(dir, "opentui.wasm"), Buffer.from([0, 0x61, 0x73, 0x6d]))
  await mkdir(join(dir, "fonts"))
  await writeFile(join(dir, "fonts", "commit-mono-400.woff2"), Buffer.from("wOF2-regular"))
  await writeFile(join(dir, "fonts", "commit-mono-700.woff2"), Buffer.from("wOF2-bold"))
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost")
    if (url.pathname === "/api/info") {
      const token = url.searchParams.get("auth_token")
      const ok =
        request.headers.authorization === basic(PASSWORD) ||
        (token !== null && Buffer.from(token, "base64").toString() === `opencode:${PASSWORD}`) ||
        /(^|; )opencode_session_\d+=good(;|$)/.test(request.headers.cookie ?? "")
      response.writeHead(ok ? 200 : 401)
      return response.end("{}")
    }
    response.writeHead(200, { "content-type": "text/plain" })
    response.end("opencode " + url.pathname)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  route = installBoardRoute({ dir })
})

afterAll(async () => {
  route.dispose()
  server.close()
  await rm(dir, { recursive: true, force: true })
})

const get = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: "manual", ...init })
const signedIn = { headers: { authorization: basic(PASSWORD) } }

describe("board route on the server's own listener", () => {
  test("the page declares its own font, preloads it and waits for it", async () => {
    const html = await (await get("/api/board/")).text()
    const v = html.match(/bundle\.js\?v=([0-9a-f]{10})/)![1]
    expect(html).toContain('font-family:"Board Mono"')
    expect(html).toContain(`src:url("fonts/commit-mono-400.woff2?v=${v}")`)
    expect(html).toContain(`src:url("fonts/commit-mono-700.woff2?v=${v}")`)
    expect(html).toContain(`<link rel="preload" as="font" type="font/woff2" crossorigin href="/api/board/fonts/commit-mono-400.woff2?v=${v}">`)
    expect(html).toContain('data-board-font="Board Mono"')
    expect(html).toContain("font-display:block")
  })

  test("the font files are served without a sign-in, as WOFF2, cached by validator, and nothing else under fonts/ is", async () => {
    for (const [name, body] of [["commit-mono-400.woff2", "wOF2-regular"], ["commit-mono-700.woff2", "wOF2-bold"]]) {
      const response = await get(`/api/board/fonts/${name}`, { headers: { "accept-encoding": "gzip" } })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("font/woff2")
      expect(response.headers.get("content-encoding")).toBeNull()
      expect(await response.text()).toBe(body)
      expect(response.headers.get("www-authenticate")).toBeNull()
      const etag = response.headers.get("etag")!
      expect((await get(`/api/board/fonts/${name}`, { headers: { "if-none-match": etag } })).status).toBe(304)
    }
    for (const path of ["/api/board/fonts/other.woff2", "/api/board/fonts/"]) expect([404, 401]).toContain((await get(path)).status)
  })

  test("a path that climbs out of fonts/ is not served from it, even sent raw", async () => {
    const raw = (path: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const url = new URL(base)
        const request = http.request({ host: url.hostname, port: url.port, method: "GET", path }, (response) => {
          let body = ""
          response.on("data", (chunk) => (body += chunk))
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body }))
        })
        request.on("error", reject)
        request.end()
      })
    for (const path of ["/api/board/fonts/../../etc/passwd", "/api/board/fonts/..%2fbundle.js", "/api/board/fonts/%2e%2e/%2e%2e/etc/passwd", "/api/board/fonts/commit-mono-400.woff2/../../../etc/passwd"]) {
      const { status, body } = await raw(path)
      expect(body).not.toContain("root:")
      expect([401, 404, 200, 308]).toContain(status)
      if (status === 200) expect(body).not.toContain("root:")
    }
  })

  test("the page, script and wasm need no sign-in and never carry a Basic challenge", async () => {
    for (const path of ["/api/board/", "/api/board/bundle.js", "/api/board/opentui.wasm"]) {
      const response = await get(path)
      expect(response.status).toBe(200)
      expect(response.headers.get("www-authenticate")).toBeNull()
    }
  })

  test("everything else is refused without credentials, with no Basic challenge", async () => {
    for (const path of ["/api/board/bundle.js.map", "/api/board/other.txt", "/api/board/nope"]) {
      const response = await get(path)
      expect(response.status).toBe(401)
      expect(response.headers.get("www-authenticate")).toBeNull()
    }
    expect((await get("/api/board/bundle.js.map", signedIn)).status).toBe(404)
  })

  test("refuses a wrong password and a wrong auth_token", async () => {
    expect((await get("/api/board/bundle.js.map", { headers: { authorization: basic("nope") } })).status).toBe(401)
    expect((await get("/api/board/bundle.js.map?auth_token=" + Buffer.from("opencode:nope").toString("base64"))).status).toBe(401)
  })

  test("serves the page for Basic credentials, an auth_token and a session cookie", async () => {
    const page = await get("/api/board/", signedIn)
    expect(page.status).toBe(200)
    expect(page.headers.get("content-type")).toContain("text/html")
    expect(page.headers.get("cache-control")).toBe("no-store")
    const html = await page.text()
    const v = html.match(/bundle\.js\?v=([0-9a-f]{10})/)![1]
    const files = ["bundle.js", "opentui.wasm", "fonts/commit-mono-400.woff2", "fonts/commit-mono-700.woff2"]
    expect(html).toBe(boardPage("/api/board/", Object.fromEntries(files.map((name) => [name, v]))))
    expect((await get("/api/board/?auth_token=" + Buffer.from(`opencode:${PASSWORD}`).toString("base64"))).status).toBe(200)
    expect((await get("/api/board/", { headers: { cookie: "opencode_session_1=good" } })).status).toBe(200)
  })

  test("serves the bundle and the wasm file, compressed on request, with a validator", async () => {
    const script = await get("/api/board/bundle.js", { headers: { ...signedIn.headers, "accept-encoding": "identity" } })
    expect(script.status).toBe(200)
    expect(script.headers.get("content-type")).toContain("text/javascript")
    expect(await script.text()).toBe("console.log('board')")
    const wasm = await get("/api/board/opentui.wasm", signedIn)
    expect(wasm.headers.get("content-type")).toBe("application/wasm")
    expect([...new Uint8Array(await wasm.arrayBuffer())]).toEqual([0, 0x61, 0x73, 0x6d])
    const etag = script.headers.get("etag")!
    expect((await get("/api/board/bundle.js", { headers: { ...signedIn.headers, "if-none-match": etag } })).status).toBe(304)
  })

  test("the page names its files with a version, and a request for that version may be kept for good", async () => {
    const html = await (await get("/api/board/", signedIn)).text()
    const v = html.match(/bundle\.js\?v=([0-9a-f]{10})/)![1]
    expect(html).toContain(`<link rel="preload" as="fetch" type="application/wasm" crossorigin href="/api/board/opentui.wasm?v=${v}">`)
    for (const name of ["bundle.js", "opentui.wasm", "fonts/commit-mono-400.woff2", "fonts/commit-mono-700.woff2"]) {
      const kept = await get(`/api/board/${name}?v=${v}`)
      expect([name, kept.headers.get("cache-control")]).toEqual([name, "public, max-age=31536000, immutable"])
      // A version that is not the current one (an old page, a guess) is checked each time.
      expect((await get(`/api/board/${name}?v=0000000000`)).headers.get("cache-control")).toBe("no-cache")
      expect((await get(`/api/board/${name}`)).headers.get("cache-control")).toBe("no-cache")
    }
    // The page itself is never kept: it is what says which version is current.
    expect((await get("/api/board/", signedIn)).headers.get("cache-control")).toBe("no-store")
  })

  test("the version changes when a file changes, and the old one is no longer kept for good", async () => {
    const html = (await (await get("/api/board/", signedIn)).text()).match(/bundle\.js\?v=([0-9a-f]{10})/)![1]
    await writeFile(join(dir, "bundle.js"), "console.log('board, rebuilt')")
    try {
      const next = (await (await get("/api/board/", signedIn)).text()).match(/bundle\.js\?v=([0-9a-f]{10})/)![1]
      expect(next).not.toBe(html)
      expect((await get(`/api/board/bundle.js?v=${html}`)).headers.get("cache-control")).toBe("no-cache")
      expect((await get(`/api/board/bundle.js?v=${next}`)).headers.get("cache-control")).toContain("immutable")
    } finally {
      await writeFile(join(dir, "bundle.js"), "console.log('board')")
    }
  })

  test("brotli when the browser takes it and the copy is ready, gzip until then, and the same bytes either way", async () => {
    const big = "console.log('board');\n".repeat(5000)
    await writeFile(join(dir, "bundle.js"), big)
    try {
      await get("/api/board/", signedIn)
      // Brotli at its best setting is made once in the background; wait for it.
      let br: Response | undefined
      for (let i = 0; i < 100; i++) {
        br = await get("/api/board/bundle.js", { headers: { "accept-encoding": "br, gzip" } })
        if (br.headers.get("content-encoding") === "br") break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(br!.headers.get("content-encoding")).toBe("br")
      expect(await br!.text()).toBe(big)
      const gz = await get("/api/board/bundle.js", { headers: { "accept-encoding": "gzip" } })
      expect(gz.headers.get("content-encoding")).toBe("gzip")
      expect(await gz.text()).toBe(big)
      expect(Number(br!.headers.get("content-length"))).toBeLessThan(Number(gz.headers.get("content-length")))
      expect((await get("/api/board/bundle.js", { headers: { "accept-encoding": "identity" } })).headers.get("content-encoding")).toBeNull()
    } finally {
      await writeFile(join(dir, "bundle.js"), "console.log('board')")
    }
  })

  test("serves only the listed files: no traversal, no other names", async () => {
    // Sent as a raw request line, so the client cannot tidy the path first.
    const port = Number(new URL(base).port)
    const raw = (path: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const request = http.request({ host: "127.0.0.1", port, path, method: "GET", headers: signedIn.headers }, (response) => {
          let body = ""
          response.on("data", (chunk) => (body += chunk))
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body }))
        })
        request.on("error", reject)
        request.end()
      })
    // Names that stay under /api/board and are not one of the three files: the board answers 404.
    for (const path of ["/api/board/other.txt", "/api/board/bundle.js/x", "/api/board/bundle.js.map.bak", "/api/board/%00bundle.js", "/api/board/..%2fetc%2fpasswd", "/api/board/bundle.js%2f..%2fx"]) {
      const { status, body } = await raw(path)
      expect(status).toBe(404)
      expect(body).not.toContain("root:")
    }
    // Dot segments leave /api/board once the server resolves them, so OpenCode's own routes answer: never the board's file.
    for (const path of ["/api/board/../bundle.js", "/api/board/%2e%2e/%2e%2e/etc/passwd", "/api/board/..\\bundle.js"]) {
      const { body } = await raw(path)
      expect(body).not.toBe("console.log('board')")
      expect(body).not.toContain("root:")
    }
  })

  test("only GET and HEAD", async () => {
    expect((await get("/api/board/", { method: "POST", ...signedIn })).status).toBe(405)
  })

  test("/board and anything under it redirect to the board's real address without credentials", async () => {
    for (const path of ["/board", "/board/", "/board/x?y=1"]) {
      const response = await get(path)
      expect(response.status).toBe(308)
      expect(response.headers.get("location")).toBe("/api/board/" + (path.includes("?") ? "?y=1" : ""))
    }
    expect(await (await get("/boardwalk", signedIn)).text()).toBe("opencode /boardwalk")
  })

  test("/api/board redirects to /api/board/ without needing credentials", async () => {
    const response = await get("/api/board?x=1")
    expect(response.status).toBe(308)
    expect(response.headers.get("location")).toBe("/api/board/?x=1")
  })

  test("every other path reaches OpenCode's own routes untouched", async () => {
    for (const path of ["/api/boardwalk", "/api/info", "/", "/api/agent"]) {
      const response = await get(path, signedIn)
      if (path === "/api/info") expect(response.status).toBe(200)
      else expect(await response.text()).toBe("opencode " + path)
    }
  })

  test("a second install takes over, and disposing it brings the first back", async () => {
    const other = await mkdtemp(join(tmpdir(), "board-route-"))
    await writeFile(join(other, "bundle.js"), "console.log('second')")
    const second = installBoardRoute({ dir: other })
    expect(await (await get("/api/board/bundle.js", { headers: { ...signedIn.headers, "accept-encoding": "identity" } })).text()).toBe("console.log('second')")
    second.dispose()
    expect(await (await get("/api/board/bundle.js", { headers: { ...signedIn.headers, "accept-encoding": "identity" } })).text()).toBe("console.log('board')")
    await rm(other, { recursive: true, force: true })
  })

  test("the wrapper is installed once however many routes register", () => {
    const first = http.Server.prototype.emit
    const again = installBoardRoute({ dir })
    expect(http.Server.prototype.emit).toBe(first)
    again.dispose()
  })
})

describe("boardPage on a phone", () => {
  const page = boardPage("/api/board/")
  test("sets the viewport to the device's width, so the text is not shrunk to fit a 980 px page", () => {
    expect(page).toMatch(/<meta name="viewport" content="[^"]*width=device-width[^"]*initial-scale=1/)
  })
  test("keeps the page from zooming, bouncing or scrolling under the finger", () => {
    expect(page).toContain("user-scalable=no")
    expect(page).toContain("touch-action:none")
    expect(page).toContain("overscroll-behavior:none")
  })
})
