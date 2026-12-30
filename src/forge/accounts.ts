import { execFile } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { replaceFile } from "../proc.js"
import { ownerOnly, WINDOWS } from "../windows.js"
import type { Kind } from "./http.js"

/**
 * The accounts a person has added to the board, one list for the whole machine. An account is a platform (GitHub, GitLab), a
 * host, and a token that works there. A project uses one account per host: the one it was pinned to, else the host's default.
 * The token never leaves this file except to the API of its own host, and is never part of anything shown to agents or the model.
 */

export type Account = { id: string; kind: Kind; host: string; login: string; token: string; addedAt: number }

/** An account as the board shows it. No token. */
export type PublicAccount = {
  id: string
  kind: Kind
  host: string
  login: string
  addedAt: number
  /** The account projects use on this host unless they pick another. */
  default: boolean
  /** The project asked about uses this one on its host, because it was pinned there. */
  pinned: boolean
  /** "saved" was added from the board; "env" is a token from an environment variable, which only a restart with another value changes. */
  source: "saved" | "env"
  /** The host refused the token. It needs replacing. */
  refused: boolean
}

type File = {
  version: 1
  accounts: Account[]
  /** The account used on a host when a project has none of its own: host -> account id. */
  defaults: Record<string, string>
  /** Per project: host -> account id. */
  pins: Record<string, Record<string, string>>
}

export const DEFAULT_HOSTS: Record<Kind, string> = { github: "github.com", gitlab: "gitlab.com" }

export const defaultAccountsFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "the-board", "accounts.json")

/** `THE_BOARD_TOKEN_CODE_CORP_COM` for code.corp.com. */
export const hostEnvName = (host: string) => `THE_BOARD_TOKEN_${host.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`

/** The variables read for a host. The general ones only for the host they are about: one host's token is never sent to another. */
export function envNames(host: string, kind: Kind): string[] {
  const names = [hostEnvName(host)]
  if (host === DEFAULT_HOSTS[kind]) names.push(...(kind === "github" ? ["GITHUB_TOKEN", "GH_TOKEN"] : ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN"]))
  return names
}

/** The token an installed CLI holds for a host, offered as a one-time import when an account is added. Replaced in tests. */
export type CliToken = (host: string, kind: Kind) => Promise<string | undefined>

const run = (file: string, args: string[]) =>
  new Promise<string | undefined>((resolve) =>
    execFile(file, args, { timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024, env: { ...process.env, NO_COLOR: "1", GH_PROMPT_DISABLED: "1", NO_PROMPT: "1" } }, (error, stdout) =>
      resolve(error ? undefined : stdout.toString().trim() || undefined),
    ),
  )

export const cliToken: CliToken = (host, kind) => (kind === "github" ? run("gh", ["auth", "token", "--hostname", host]) : run("glab", ["config", "get", "token", "--host", host]))

export type AccountStoreOptions = {
  file?: string
  env?: Record<string, string | undefined>
  cli?: CliToken | false
  now?: () => number
}

const empty = (): File => ({ version: 1, accounts: [], defaults: {}, pins: {} })

export class AccountStore {
  private readonly file: string
  private readonly env: Record<string, string | undefined>
  private readonly cliImport: CliToken | false
  private readonly now: () => number
  /** Accounts the host refused, by id and token, so a refused token is skipped until it is replaced. */
  private refused = new Set<string>()
  /** The names of accounts that come from the environment, learned from the host. */
  private envLogins = new Map<string, string>()
  private listeners = new Set<() => void>()

  constructor(options: AccountStoreOptions = {}) {
    this.file = options.file ?? defaultAccountsFile()
    this.env = options.env ?? process.env
    this.cliImport = options.cli === undefined ? cliToken : options.cli
    this.now = options.now ?? Date.now
  }

  /** Called after every change, so the board refreshes. */
  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private changed() {
    this.listeners.forEach((listener) => listener())
  }

  private read(): File {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as Partial<File>
      if (!data || typeof data !== "object" || !Array.isArray(data.accounts)) return empty()
      return { version: 1, accounts: data.accounts.filter((a) => a && typeof a.id === "string" && typeof a.token === "string"), defaults: data.defaults ?? {}, pins: data.pins ?? {} }
    } catch {
      return empty()
    }
  }

  private write(data: File) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp`
    // The mode is set when the file is created, so the token is never readable by others, not even for a moment.
    if (WINDOWS) {
      writeFileSync(tmp, "")
      ownerOnly(tmp)
    }
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    chmodSync(tmp, 0o600)
    replaceFile(tmp, this.file)
    // Whichever way the file got into place (a rename, or a write into the old one), it ends with the owner's access list alone.
    if (WINDOWS) ownerOnly(this.file)
  }

  private fromEnv(host: string, kind: Kind): { id: string; token: string } | undefined {
    for (const name of envNames(host, kind)) {
      const token = this.env[name]?.trim()
      if (token) return { id: `env:${host}`, token }
    }
    return undefined
  }

  /** The account a project uses on a host, with its token. Nothing when there is none: someone has to add one. */
  resolve(projectID: string | undefined, host: string, kind: Kind): { id: string; login: string; token: string; source: "saved" | "env" } | undefined {
    const data = this.read()
    const onHost = data.accounts.filter((a) => a.host === host && a.kind === kind)
    const usable = (a: Account | undefined) => (a && !this.refused.has(`${a.id}:${a.token}`) ? a : undefined)
    const pinned = projectID ? usable(onHost.find((a) => a.id === data.pins[projectID]?.[host])) : undefined
    // The pin, then the default, then any account on the host that still works: a refused token must not hide a good one.
    const chosen = pinned ?? usable(onHost.find((a) => a.id === data.defaults[host])) ?? onHost.find((a) => usable(a))
    if (chosen) return { id: chosen.id, login: chosen.login, token: chosen.token, source: "saved" }
    const env = this.fromEnv(host, kind)
    if (env && !this.refused.has(`${env.id}:${env.token}`)) return { id: env.id, login: this.envLogins.get(env.id) ?? "", token: env.token, source: "env" }
    return undefined
  }

  /** The host refused this account's token: stop using it until it is replaced. */
  reject(id: string, token: string) {
    this.refused.add(`${id}:${token}`)
    this.changed()
  }

  /** The login of an account that comes from the environment, once the host has said it. */
  learnLogin(id: string, login: string) {
    if (id.startsWith("env:")) this.envLogins.set(id, login)
  }

  /** Every account, and the environment tokens for the hosts that have none saved. The project says which one it uses. */
  list(projectID?: string): PublicAccount[] {
    const data = this.read()
    const out: PublicAccount[] = data.accounts.map((a) => ({
      id: a.id,
      kind: a.kind,
      host: a.host,
      login: a.login,
      addedAt: a.addedAt,
      default: data.defaults[a.host] === a.id || (!data.defaults[a.host] && data.accounts.find((o) => o.host === a.host)?.id === a.id),
      pinned: !!projectID && data.pins[projectID]?.[a.host] === a.id,
      source: "saved",
      refused: this.refused.has(`${a.id}:${a.token}`),
    }))
    for (const kind of ["github", "gitlab"] as Kind[]) {
      const host = DEFAULT_HOSTS[kind]
      const env = this.fromEnv(host, kind)
      if (env && !out.some((a) => a.host === host)) {
        out.push({ id: env.id, kind, host, login: this.envLogins.get(env.id) ?? "", addedAt: 0, default: true, pinned: false, source: "env", refused: this.refused.has(`${env.id}:${env.token}`) })
      }
    }
    return out
  }

  /** Adds an account, or replaces the token of the one that has the same login on the same host. Returns its id. */
  add(input: { kind: Kind; host: string; login: string; token: string }): string {
    const token = input.token.trim()
    if (!token) throw new Error("The token is empty.")
    if (/\s/.test(token)) throw new Error("A token has no spaces or line breaks: copy only the token.")
    const host = input.host.trim().toLowerCase()
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw new Error(`"${input.host}" is not a host name.`)
    const login = input.login.trim()
    if (!login) throw new Error("The account has no login.")
    const data = this.read()
    const existing = data.accounts.find((a) => a.host === host && a.login.toLowerCase() === login.toLowerCase())
    let id: string
    if (existing) {
      existing.token = token
      existing.kind = input.kind
      id = existing.id
    } else {
      id = `${input.kind}:${host}:${login}`
      data.accounts.push({ id, kind: input.kind, host, login, token, addedAt: this.now() })
    }
    if (!data.defaults[host]) data.defaults[host] = id
    this.write(data)
    this.refused = new Set([...this.refused].filter((item) => !item.startsWith(`${id}:`)))
    this.changed()
    return id
  }

  remove(id: string): boolean {
    const data = this.read()
    const account = data.accounts.find((a) => a.id === id)
    if (!account) return false
    data.accounts = data.accounts.filter((a) => a.id !== id)
    if (data.defaults[account.host] === id) {
      const next = data.accounts.find((a) => a.host === account.host)
      if (next) data.defaults[account.host] = next.id
      else delete data.defaults[account.host]
    }
    for (const pins of Object.values(data.pins)) if (pins[account.host] === id) delete pins[account.host]
    this.write(data)
    this.changed()
    return true
  }

  setDefault(id: string) {
    const data = this.read()
    const account = data.accounts.find((a) => a.id === id)
    if (!account) throw new Error("No such account.")
    data.defaults[account.host] = id
    this.write(data)
    this.changed()
  }

  /** The project uses this account on its host. `null` goes back to the host's default. */
  pin(projectID: string, id: string | null, host?: string) {
    const data = this.read()
    if (id === null) {
      if (!host) throw new Error("Say which host to stop pinning.")
      if (data.pins[projectID]) delete data.pins[projectID][host]
    } else {
      const account = data.accounts.find((a) => a.id === id)
      if (!account) throw new Error("No such account.")
      data.pins[projectID] = { ...(data.pins[projectID] ?? {}), [account.host]: id }
    }
    this.write(data)
    this.changed()
  }

  /** The token an installed gh or glab holds for the host, for a person to import when adding an account. Never listed or sent to the page. */
  async importable(host: string, kind: Kind): Promise<string | undefined> {
    return this.cliImport ? this.cliImport(host, kind).catch(() => undefined) : undefined
  }
}

/** One store per process: every project's plugin instance shares the machine's accounts, and a change made in one is seen by all. */
export function accountStoreSingleton(options: AccountStoreOptions = {}): AccountStore {
  const key = Symbol.for("the-board.account-store")
  const holder = globalThis as unknown as Record<symbol, AccountStore | undefined>
  return (holder[key] ??= new AccountStore(options))
}
