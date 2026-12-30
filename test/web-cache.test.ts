import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { emptySnapshot, type Snapshot } from "../src/board.js"
import { createHttpApi, EVENT_TYPES, nextRetryDelay } from "../src/web/api.js"
import { diffParts } from "../src/sync-server.js"
import { splitSnapshot } from "../src/sync.js"
import { trackVisibility, type DocumentLike } from "../src/web/visibility.js"

type Call = { url: string; method: string; headers: Record<string, string> }

const board = (title: string): Snapshot => ({
  ...emptySnapshot,
  tasks: [{ id: "t", title, status: "working", parent: null, note: "", sessionID: null, archived: false, agent: null, createdAt: 1, updatedAt: 1 }] as Snapshot["tasks"],
})

/** A server that answers `list` with the board of the project named in the request, and counts what it is asked. */
const fake = (boards: Record<string, Snapshot>) => {
  const calls: Call[] = []
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>
    calls.push({ url, method: init.method ?? "GET", headers })
    if (url.endsWith("/api/project")) return Response.json([{ canonical: "/a", time: { active: 2 } }, { canonical: "/b", time: { active: 1 } }])
    const board = boards[headers["x-opencode-directory"]!] ?? emptySnapshot
    if (url.includes("/api/rpc/the-board/list")) return Response.json({ output: board })
    // The real protocol: what the caller wants and does not already hold, by hash.
    if (url.includes("/api/rpc/the-board/sync")) {
      const { have, want } = JSON.parse(String(init.body)).input
      return Response.json({ output: diffParts(splitSnapshot(board), have, want) })
    }
    return new Response("no", { status: 404 })
  }) as unknown as typeof fetch
  return { calls, fetcher, count: (part: string) => calls.filter((call) => call.url.includes(part)).length }
}

const memoryStorage = () => {
  const data = new Map<string, string>()
  return {
    data,
    writes: 0,
    getItem: (key: string) => data.get(key) ?? null,
    setItem(this: { writes: number }, key: string, value: string) {
      this.writes++
      data.set(key, value)
    },
    removeItem: (key: string) => void data.delete(key),
  }
}

const make = (server: ReturnType<typeof fake>, over: Record<string, unknown> = {}) =>
  createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: server.fetcher, persistMs: 0, ...over })

describe("a snapshot kept for each project", () => {
  test("nothing is kept before the first answer, then the last answer of that project is", async () => {
    const server = fake({ "/a": board("A"), "/b": board("B") })
    const api = make(server)
    expect(api.cached()).toBeUndefined()
    await api.list()
    expect(api.cached()!.tasks[0]!.title).toBe("A")
    expect(api.cached("/b")).toBeUndefined()
    api.setDirectory("/b")
    expect(api.cached()).toBeUndefined()
    await api.list()
    expect(api.cached()!.tasks[0]!.title).toBe("B")
    expect(api.cached("/a")!.tasks[0]!.title).toBe("A")
    api.close()
  })

  test("an answer that arrives after the page moved on is kept for the project it was asked for", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const calls: string[] = []
    const fetcher = (async (_url: string, init: RequestInit = {}) => {
      const directory = (init.headers as Record<string, string>)["x-opencode-directory"]!
      calls.push(directory)
      await gate
      const { have, want } = JSON.parse(String(init.body)).input
      return Response.json({ output: diffParts(splitSnapshot(board(directory)), have, want) })
    }) as unknown as typeof fetch
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: fetcher, persistMs: 0 })
    const slow = api.list()
    api.setDirectory("/b")
    release()
    await slow
    expect(api.cached("/a")!.tasks[0]!.title).toBe("/a")
    expect(api.cached("/b")).toBeUndefined()
    api.close()
  })

  test("it survives a page load through storage, and an old or broken entry is ignored", async () => {
    const storage = memoryStorage()
    const first = make(fake({ "/a": board("A") }), { storage })
    await first.list()
    first.close()
    expect(storage.data.size).toBe(1)
    const second = make(fake({}), { storage })
    expect(second.cached()!.tasks[0]!.title).toBe("A")
    second.close()
    // a day later it is not shown any more
    const later = make(fake({}), { storage, now: () => Date.now() + 25 * 60 * 60 * 1000 })
    expect(later.cached()).toBeUndefined()
    later.close()
    storage.data.set("the-board.snapshots", "{not json")
    expect(make(fake({}), { storage }).cached()).toBeUndefined()
    storage.data.set("the-board.snapshots", JSON.stringify({ "/a": { at: Date.now(), snapshot: { tasks: 1 } } }))
    expect(make(fake({}), { storage }).cached()).toBeUndefined()
  })

  test("only the latest few projects are kept", async () => {
    const boards = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/p${i}`, board(`P${i}`)]))
    const api = make(fake(boards))
    for (let i = 0; i < 10; i++) {
      api.setDirectory(`/p${i}`)
      await api.list()
    }
    expect(api.cached("/p0")).toBeUndefined()
    expect(api.cached("/p1")).toBeUndefined()
    expect(api.cached("/p2")).toBeDefined()
    expect(api.cached("/p9")).toBeDefined()
    api.close()
  })

  test("storage is written at most once per window however many answers arrive, and again on close", async () => {
    const storage = memoryStorage()
    const api = make(fake({ "/a": board("A") }), { storage, persistMs: 60 })
    for (let i = 0; i < 6; i++) await api.list()
    expect(storage.writes).toBe(0)
    await Bun.sleep(100)
    expect(storage.writes).toBe(1)
    // the same board again writes nothing
    await api.list()
    await Bun.sleep(100)
    expect(storage.writes).toBe(1)
    api.close()
  })

  test("clearCache forgets everything, in memory and in storage, and a 401 does it too", async () => {
    const storage = memoryStorage()
    const server = fake({ "/a": board("A") })
    const api = make(server, { storage })
    await api.list()
    await api.projects()
    api.clearCache()
    expect(api.cached()).toBeUndefined()
    expect(storage.data.size).toBe(0)
    await api.projects()
    expect(server.count("/api/project")).toBe(2)
    await api.list()
    let signedOut = 0
    const refused = createHttpApi({
      baseUrl: "http://server:1",
      password: "p",
      directory: "/a",
      storage,
      persistMs: 0,
      onSignedOut: () => signedOut++,
      fetch: (async (url: string) => (String(url).includes("/list") ? new Response("no", { status: 401 }) : Response.json({ output: board("A") }))) as unknown as typeof fetch,
    })
    storage.data.set("the-board.snapshots", JSON.stringify({ "/a": { at: Date.now(), snapshot: board("A") } }))
    await refused.list().catch(() => undefined)
    expect(signedOut).toBe(1)
    expect(refused.cached()).toBeUndefined()
    expect(storage.data.has("the-board.snapshots")).toBe(false)
  })
})

describe("the project list", () => {
  test("the switcher opens from the last list, and an old one is refreshed in the background", async () => {
    let clock = 1_000_000
    const server = fake({})
    const api = make(server, { now: () => clock })
    const first = await api.projects()
    expect(first.map((p) => p.directory)).toEqual(["/a", "/b"])
    expect(server.count("/api/project")).toBe(1)
    await api.projects()
    expect(server.count("/api/project")).toBe(1)
    clock += 31_000
    expect((await api.projects()).map((p) => p.directory)).toEqual(["/a", "/b"])
    await Bun.sleep(10)
    expect(server.count("/api/project")).toBe(2)
    api.close()
  })

  test("two asks at the same time are one request", async () => {
    const server = fake({})
    const api = make(server)
    await Promise.all([api.projects(), api.projects(), api.projects()])
    expect(server.count("/api/project")).toBe(1)
    api.close()
  })
})

describe("the event stream", () => {
  const stream = (frames: () => string[]) => {
    const encoder = new TextEncoder()
    const opened: { at: number; url: string }[] = []
    const fetcher = (async (url: string) => {
      opened.push({ at: Date.now(), url })
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const frame of frames()) controller.enqueue(encoder.encode(frame))
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    }) as unknown as typeof fetch
    return { opened, fetcher }
  }
  const update = 'data: {"id":"1","type":"rpc.the-board.updated","location":{"directory":"/a"},"data":{}}\n\n'

  test("it asks for the board's events only", () => {
    expect(EVENT_TYPES).toBe("rpc.the-board.updated")
  })

  test("a burst of updates is one call after the first, which goes out at once", async () => {
    const s = stream(() => [update, update, update, update, update])
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: s.fetcher, coalesceMs: 80 })
    const times: number[] = []
    const start = Date.now()
    const stop = api.onUpdated(() => times.push(Date.now() - start))
    await Bun.sleep(250)
    stop()
    api.close()
    expect(times.length).toBe(2)
    expect(times[0]!).toBeLessThan(40)
    expect(times[1]!).toBeGreaterThanOrEqual(70)
  })

  test("with coalescing off every update is passed on", async () => {
    const s = stream(() => [update, update, update])
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: s.fetcher, coalesceMs: 0 })
    let count = 0
    const stop = api.onUpdated(() => count++)
    await Bun.sleep(80)
    stop()
    api.close()
    expect(count).toBe(3)
  })

  test("a project switch that unsubscribes and subscribes again reuses the open stream", async () => {
    const s = stream(() => [])
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: s.fetcher, graceMs: 200 })
    const stop = api.onUpdated(() => {})
    await Bun.sleep(20)
    stop()
    const again = api.onUpdated(() => {})
    await Bun.sleep(300)
    expect(s.opened.length).toBe(1)
    again()
    api.close()
  })

  test("with nobody listening the stream is closed after the grace period", async () => {
    const s = stream(() => [])
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: s.fetcher, graceMs: 30 })
    const stop = api.onUpdated(() => {})
    await Bun.sleep(20)
    stop()
    await Bun.sleep(80)
    const next = api.onUpdated(() => {})
    await Bun.sleep(20)
    expect(s.opened.length).toBe(2)
    next()
    api.close()
  })

  test("a server that is down is asked again after a growing wait, up to 30 s", () => {
    const waits = [2000]
    for (let i = 0; i < 6; i++) waits.push(nextRetryDelay(waits.at(-1)!))
    expect(waits).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000])
  })

  test("after a failed connection nothing asks again at once", async () => {
    const opened: number[] = []
    const fetcher = (async () => {
      opened.push(Date.now())
      throw new Error("down")
    }) as unknown as typeof fetch
    const api = createHttpApi({ baseUrl: "http://server:1", password: "p", directory: "/a", fetch: fetcher })
    const stop = api.onUpdated(() => {})
    await Bun.sleep(60)
    stop()
    api.close()
    expect(opened.length).toBe(1)
  })
})

describe("trackVisibility", () => {
  const fakeDocument = (state: string) => {
    const listeners = new Set<() => void>()
    const doc: DocumentLike & { set(state: string): void; count(): number } = {
      visibilityState: state,
      addEventListener: (_type, listener) => void listeners.add(listener),
      removeEventListener: (_type, listener) => void listeners.delete(listener),
      set(next) {
        doc.visibilityState = next
        listeners.forEach((listener) => listener())
      },
      count: () => listeners.size,
    }
    return doc
  }

  test("follows the tab, and tells subscribers only when it comes back", () => {
    createRoot((dispose) => {
      const doc = fakeDocument("visible")
      const tracker = trackVisibility(doc)
      const back: number[] = []
      tracker.subscribe(() => back.push(1))
      expect(tracker.visible()).toBe(true)
      doc.set("hidden")
      expect(tracker.visible()).toBe(false)
      expect(back).toEqual([])
      doc.set("hidden")
      doc.set("visible")
      expect(tracker.visible()).toBe(true)
      expect(back).toEqual([1])
      tracker.dispose()
      expect(doc.count()).toBe(0)
      dispose()
    })
  })

  test("a page that starts hidden is hidden, and with no document it is always visible", () => {
    createRoot((dispose) => {
      expect(trackVisibility(fakeDocument("hidden")).visible()).toBe(false)
      expect(trackVisibility(undefined).visible()).toBe(true)
      dispose()
    })
  })
})
