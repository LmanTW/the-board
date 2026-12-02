// Browser stand-ins for the node:* modules @opentui/core imports. They are inert: the browser build has no
// files, workers or child processes, and core only reaches them on paths the board does not take.
// Every name here is one core, solid or keymap actually imports (see the census in the commit message).
const unavailable = (what: string) => (): never => {
  throw new Error(`${what} is not available in the browser build`)
}
const noop = () => {}

// node:url
export const fileURLToPath = (url: string | URL) => new URL(String(url)).pathname
export const pathToFileURL = (path: string) => new URL(`file://${path}`)

// node:module
export const createRequire = () => Object.assign(unavailable("require()"), { resolve: unavailable("require.resolve()") })

// node:fs and node:fs/promises
// zig.ts checks that the native library path exists before loading it; the wasm module is already instantiated.
export const existsSync = (path: unknown) => path === "opentui.wasm"
export const statSync = unavailable("statSync")
export const readFileSync = unavailable("readFileSync")
export const readdirSync = unavailable("readdirSync")
export const realpathSync = (path: string) => path
export const appendFileSync = noop
export const writeFileSync = noop
export const writeSync = noop
export const mkdirSync = noop
export const mkdtempSync = unavailable("mkdtempSync")
export const renameSync = noop
export const rmSync = noop
export const unlinkSync = noop
export const cpSync = noop
export const symlinkSync = noop
export const readFile = unavailable("readFile")
export const writeFile = unavailable("writeFile")
export const mkdir = unavailable("mkdir")
export const mkdtemp = unavailable("mkdtemp")
export const open = unavailable("open")
export const stat = unavailable("stat")
export const readdir = unavailable("readdir")
export const rename = unavailable("rename")
export const rm = unavailable("rm")
export const unlink = unavailable("unlink")
export const chmod = unavailable("chmod")
export type FileHandle = never

// node:worker_threads
export const parentPort = null
export const isMainThread = true
export const workerData = undefined
export class Worker {
  constructor() {
    throw new Error("Workers are not available in the browser build")
  }
}

// node:os
export const tmpdir = () => "/tmp"
export const hostname = () => "browser"
export const release = () => "browser"
export const cpus = () => []
export const loadavg = () => [0, 0, 0]
export const availableParallelism = () => 1

// node:crypto
export const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size))
export const createHash = unavailable("createHash")

// node:child_process
export const spawn = unavailable("spawn")
export const spawnSync = unavailable("spawnSync")

// node:console
export class Console {
  log = console.log.bind(console)
  error = console.error.bind(console)
  warn = console.warn.bind(console)
  info = console.info.bind(console)
  debug = console.debug.bind(console)
}

// Default imports (`import os from "os"`, `import fs from "fs"`).
export default {
  tmpdir,
  hostname,
  release,
  cpus,
  loadavg,
  availableParallelism,
  homedir: () => "/",
  platform: () => "browser",
  arch: () => "wasm32",
  EOL: "\n",
  existsSync,
  readFileSync,
  statSync,
  fileURLToPath,
  pathToFileURL,
}
