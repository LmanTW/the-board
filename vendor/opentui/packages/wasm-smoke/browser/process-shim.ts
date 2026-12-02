import { Buffer } from "node:buffer"
// A minimal `process` for the browser, installed as a side effect. Import this module FIRST in a browser entry:
// bun-ffi-structs reads process.arch / process.versions while it loads, and core reads process.env and
// process.hrtime. arch "wasm32" makes bun-ffi-structs lay "pointer" fields out as 4 bytes, matching the module.
// A small event emitter: core registers exit and signal listeners on process and on its streams.
function emitter<T extends object>(target: T): T & Record<string, any> {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>()
  const api: Record<string, any> = {
    on(event: string, handler: (...args: unknown[]) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)!.add(handler)
      return this
    },
    once(event: string, handler: (...args: unknown[]) => void) {
      const wrapper = (...args: unknown[]) => {
        api.off(event, wrapper)
        handler(...args)
      }
      return api.on(event, wrapper)
    },
    off(event: string, handler: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(handler)
      return this
    },
    removeAllListeners(event?: string) {
      if (event) handlers.delete(event)
      else handlers.clear()
      return this
    },
    emit(event: string, ...args: unknown[]) {
      const set = handlers.get(event)
      if (!set || set.size === 0) return false
      for (const handler of [...set]) handler(...args)
      return true
    },
    listenerCount: (event: string) => handlers.get(event)?.size ?? 0,
    listeners: (event: string) => [...(handlers.get(event) ?? [])],
    setMaxListeners() {
      return this
    },
    getMaxListeners: () => 100,
  }
  api.addListener = api.on
  api.prependListener = api.on
  api.removeListener = api.off
  return Object.assign(target, api)
}
const stream = (fd: number) =>
  emitter({
    fd,
    isTTY: false,
    columns: 80,
    rows: 24,
    writable: true,
    readable: true,
    write: () => true,
    end: () => {},
    setRawMode: () => {},
    resume: () => {},
    pause: () => {},
    setEncoding: () => {},
    ref: () => {},
    unref: () => {},
  })

if (typeof (globalThis as { process?: unknown }).process === "undefined") {
  const start = performance.now()
  ;(globalThis as any).process = emitter({
    env: {} as Record<string, string | undefined>,
    execPath: "browser",
    execArgv: [] as string[],
    title: "browser",
    release: { name: "browser" },
    argv: ["browser"],
    platform: "browser",
    arch: "wasm32",
    versions: {},
    version: "browser",
    pid: 1,
    cwd: () => "/",
    exit: (code?: number) => {
      throw new Error(`process.exit(${code ?? 0}) called in the browser`)
    },
    nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => callback(...args)),
    hrtime: Object.assign(
      (previous?: [number, number]): [number, number] => {
        const now = performance.now() - start
        const seconds = Math.floor(now / 1000)
        const nanoseconds = Math.round((now % 1000) * 1e6)
        return previous ? [seconds - previous[0], nanoseconds - previous[1]] : [seconds, nanoseconds]
      },
      { bigint: () => BigInt(Math.round((performance.now() - start) * 1e6)) },
    ),
    memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }),
    uptime: () => (performance.now() - start) / 1000,
    emitWarning: () => {},
    stdin: stream(0),
    stdout: stream(1),
    stderr: stream(2),
  })
}

// setImmediate/clearImmediate: core's session scheduler runs on them. A MessageChannel turn runs after pending
// microtasks and before the next timer, which is the closest browser match.
const globals = globalThis as any
if (typeof globals.setImmediate === "undefined") {
  const channel = new MessageChannel()
  const queue = new Map<number, () => void>()
  let nextHandle = 1
  channel.port1.onmessage = (event: MessageEvent<number>) => {
    const callback = queue.get(event.data)
    if (!callback) return
    queue.delete(event.data)
    callback()
  }
  globals.setImmediate = (callback: (...args: unknown[]) => void, ...args: unknown[]) => {
    const handle = nextHandle++
    queue.set(handle, () => callback(...args))
    channel.port2.postMessage(handle)
    return handle
  }
  globals.clearImmediate = (handle: number) => void queue.delete(handle)
}

// core uses Buffer as a global on its stdin path (Buffer.from, Buffer.isBuffer, Buffer.byteLength).
if (typeof globals.Buffer === "undefined") globals.Buffer = Buffer
