import type { Plugin } from "@opencode/plugin"
import type { Context as ForgeContext } from "../forge.js"
import type { NameStore } from "../names.js"
import type { CommandQueue, QueueOptions } from "../queue.js"
import type { QuestionStore } from "../questions.js"
import type { BoardStore } from "../store.js"
import type { TaskStore } from "../tasks.js"

type Setup = NonNullable<Parameters<typeof Plugin.define>[0]["setup"]>
export type PluginContext = Parameters<Setup>[0]
export type Editor = Parameters<Parameters<PluginContext["tool"]["transform"]>[0]>[0]

export type BoardOptions = Partial<QueueOptions> & {
  /** Run queued commands inside a per-project Nix environment when one exists. Default true. */
  nix?: boolean
  /** Where the per-project Nix files live: `<dir>/<project folder name>.nix`. Default `~/environments`. */
  nixEnvDir?: string
  /** Add the board rules (AGENTS.md) to the system prompt. Default true. */
  context?: boolean
  /** Serve the web board on the OpenCode server's port. Default true. */
  web?: boolean
  /** Hosts that are GitLab although their name does not say so (a self-hosted one). A URL with /merge_requests/ needs no entry; this only decides where `pr_create` opens a request. */
  gitlabHosts?: string[]
  /** Comment posted on a new PR to ask for a review; `false` posts none. Default asks @claude. */
  reviewRequest?: string | false
}

export type Services = {
  ctx: PluginContext
  /** The accounts the board signs in to git hosts with, and the project they are used for (see forge/accounts.ts). */
  forge: ForgeContext
  options: BoardOptions
  projectID: string
  queue: CommandQueue
  store: BoardStore
  questions: QuestionStore
  tasks: TaskStore
  names: NameStore
  envFile: string | undefined
  notify: () => void
  sessionInfo: (sessionID: string) => Promise<{ title?: string; directory?: string; model?: { id: string; providerID: string; variant?: string } } | undefined>
}

export const text = (content: string) => ({ content })

/** The agent's own name, given out on first use like the session title is. A subagent has none. */
export const agentName = async ({ names, sessionInfo }: Pick<Services, "names" | "sessionInfo">, sessionID: string) => {
  const info = await sessionInfo(sessionID).catch(() => undefined)
  if ((info as { parentID?: string } | undefined)?.parentID) return undefined
  return (await names.all())[sessionID] ?? (await names.assign(sessionID, async () => true))
}

export const requireCapital = (what: string, value: string) => {
  const first = value.trim()[0]
  if (first && first !== first.toUpperCase())
    throw new Error(`${what} must start with a capital letter, got "${value.trim()}". Call again with a capitalised ${what}.`)
}

export const urlProperty = { type: "string", description: "URL of the pull request." }
