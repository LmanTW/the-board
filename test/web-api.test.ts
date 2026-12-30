import { describe, expect, test } from "bun:test"
import { createHttpApi } from "../src/web/api.js"

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

const fakeServer = (handler: (call: Call) => Response | Promise<Response>) => {
  const calls: Call[] = []
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    return handler(call)
  }) as unknown as typeof fetch
  return { calls, fetcher }
}

const options = (fetcher: typeof fetch) => ({ baseUrl: "http://server:1/", password: "p@ss:word", directory: "/work/app", fetch: fetcher })

describe("createHttpApi", () => {
  test("posts the RPC to the plugin route with Basic auth and the project directory", async () => {
    const server = fakeServer(() => Response.json({ output: { changed: {} } }))
    const api = createHttpApi(options(server.fetcher))
    await api.list("prs")
    const [call] = server.calls
    expect(call!.url).toBe("http://server:1/api/rpc/the-board/sync")
    expect(call!.method).toBe("POST")
    expect(call!.headers["x-opencode-directory"]).toBe("/work/app")
    expect(call!.headers.authorization).toBe(`Basic ${btoa("opencode:p@ss:word")}`)
    // nothing is held yet, so nothing is claimed; the PRs tab wants what every tab wants plus its own
    expect(call!.body).toEqual({ input: { have: {}, want: ["states", "questions", "jobs", "recent", "usage", "counts", "account", "entries", "tasks"] } })
  })

  test("a server that has no sync is asked for the whole board, once, and then asked for it directly", async () => {
    const server = fakeServer((call) =>
      call.url.endsWith("/sync")
        ? new Response('{"_tag":"RpcError","type":"rpc.method_not_found","message":"Unknown RPC method: the-board.sync"}', { status: 400 })
        : Response.json({ output: { questions: [] } }),
    )
    const api = createHttpApi(options(server.fetcher))
    expect(await api.list("prs")).toEqual({ questions: [] } as any)
    await api.list("prs")
    expect(server.calls.map((call) => call.url.split("/").pop())).toEqual(["sync", "list", "list"])
  })

  test("sends each action's input under input", async () => {
    const server = fakeServer(() => Response.json({ output: {} }))
    const api = createHttpApi(options(server.fetcher))
    await api.answer({ id: "q1", answer: "yes" })
    await api.archive({ id: "t1" })
    await api.deleteTask({ id: "t2" })
    await api.btw({ id: "q1", text: "why?" })
    expect(server.calls.map((call) => [call.url.split("/").pop(), call.body])).toEqual([
      ["answer", { input: { id: "q1", answer: "yes" } }],
      ["archive", { input: { id: "t1" } }],
      ["deleteTask", { input: { id: "t2" } }],
      ["btw", { input: { id: "q1", text: "why?" } }],
    ])
  })

  test("turns a non-2xx answer into an error that names the method and status", async () => {
    const server = fakeServer(() => new Response("unauthorized", { status: 401 }))
    const api = createHttpApi(options(server.fetcher))
    await expect(api.list()).rejects.toThrow("answered 401 to sync: unauthorized")
  })

  test("calls listeners on connect and on board updates, and ignores other events", async () => {
    const encoder = new TextEncoder()
    const frames = [
      'data: {"id":"1","type":"server.connected","data":{}}\n\n',
      ': heartbeat\n\n',
      'data: {"id":"2","type":"session.created","data":{}}\n\n',
      'data: {"id":"3","type":"rpc.the-board.updated","location":{"directory":"/work/app"},"data":{}}\n\n',
      'data: {"id":"4","type":"rpc.other.updated","data":{}}\n\n',
      'data: {"id":"5","type":"rpc.the-board.updated","location":{"directory":"/work/elsewhere"},"data":{}}\n\n',
    ]
    const server = fakeServer(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              // Split mid-frame to cover buffering across chunks.
              const text = frames.join("")
              controller.enqueue(encoder.encode(text.slice(0, 40)))
              controller.enqueue(encoder.encode(text.slice(40)))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    )
    const api = createHttpApi(options(server.fetcher))
    let count = 0
    const stop = api.onUpdated(() => count++)
    for (let wait = 0; wait < 50 && count < 2; wait++) await Bun.sleep(10)
    stop()
    api.close()
    expect(count).toBe(2)
    expect(server.calls[0]!.url).toBe("http://server:1/api/event?types=rpc.the-board.updated")
    expect(server.calls[0]!.headers.accept).toBe("text/event-stream")
  })

  test("lists projects once per directory, most recently active first, skipping rows without a directory", async () => {
    const server = fakeServer(() =>
      Response.json([
        { id: "a", canonical: "/work/old", time: { active: 10 } },
        { id: "b", canonical: "/work/app", time: { active: 50 } },
        { id: "c", canonical: "/work/app", time: { active: 90 } },
        { id: "d", time: { active: 99 } },
        { id: "global" },
        { id: "e", canonical: "/", time: { active: 5 } },
      ]),
    )
    const api = createHttpApi(options(server.fetcher))
    // each project keeps its id: a pinned account is kept under it (the row with the most recent activity wins for a directory)
    expect(await api.projects()).toEqual([
      { id: "c", directory: "/work/app", name: "app", active: 90 },
      { id: "a", directory: "/work/old", name: "old", active: 10 },
      { id: "e", directory: "/", name: "/", active: 5 },
    ])
    expect(server.calls[0]!.url).toBe("http://server:1/api/project")
    expect(server.calls[0]!.headers.authorization).toBe(`Basic ${btoa("opencode:p@ss:word")}`)
  })

  test("setDirectory changes the project of every later call", async () => {
    const server = fakeServer(() => Response.json({ output: { changed: {} } }))
    const api = createHttpApi(options(server.fetcher))
    await api.list()
    api.setDirectory("/work/other")
    await api.list()
    expect(api.directory()).toBe("/work/other")
    expect(server.calls.map((call) => call.headers["x-opencode-directory"])).toEqual(["/work/app", "/work/other"])
  })

  test("after setDirectory, board updates are filtered to the new project", async () => {
    const encoder = new TextEncoder()
    const frame = (directory: string) => `data: {"type":"rpc.the-board.updated","location":{"directory":"${directory}"},"data":{}}\n\n`
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const server = fakeServer(
      () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(encoder.encode(frame("/work/app")))
              await gate
              controller.enqueue(encoder.encode(frame("/work/app") + frame("/work/other")))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    )
    const api = createHttpApi(options(server.fetcher))
    let count = 0
    const stop = api.onUpdated(() => count++)
    for (let wait = 0; wait < 50 && count < 1; wait++) await Bun.sleep(10)
    api.setDirectory("/work/other")
    release()
    for (let wait = 0; wait < 50 && count < 2; wait++) await Bun.sleep(10)
    await Bun.sleep(30)
    stop()
    api.close()
    // One for /work/app before the switch, one for /work/other after it; the /work/app frame after it is ignored.
    expect(count).toBe(2)
  })

  test("without a password it sends no Authorization header and relies on the session cookie", async () => {
    const seen: (string | undefined)[] = []
    const calls: Call[] = []
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      seen.push(init.credentials)
      calls.push({ url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: undefined })
      return Response.json({ output: {} })
    }) as unknown as typeof fetch
    const api = createHttpApi({ baseUrl: "http://page:1", directory: "/work/app", fetch: fetcher })
    await api.list()
    expect(calls[0]!.headers.authorization).toBeUndefined()
    expect(calls[0]!.headers["x-opencode-directory"]).toBe("/work/app")
    expect(seen[0]).toBe("same-origin")
  })

  test("with a password it never sends cookies", async () => {
    const seen: (string | undefined)[] = []
    const fetcher = (async (_url: string, init: RequestInit = {}) => {
      seen.push(init.credentials)
      return Response.json({ output: {} })
    }) as unknown as typeof fetch
    await createHttpApi(options(fetcher)).list()
    expect(seen[0]).toBe("omit")
  })

  test("a 401 from any call tells the page it was signed out", async () => {
    let signedOut = 0
    const server = fakeServer(() => new Response("sign in first", { status: 401 }))
    const api = createHttpApi({ ...options(server.fetcher), onSignedOut: () => signedOut++ })
    await expect(api.list()).rejects.toThrow("401")
    await expect(api.projects()).rejects.toThrow("401")
    expect(signedOut).toBe(2)
  })
})
