import { execFile } from "node:child_process"
import { AccountStore } from "./forge/accounts.js"
import { createForgeApi, NotSignedInError, type ForgeApi, type Kind } from "./forge/http.js"
import { chooseTarget } from "./forge/target.js"
import * as github from "./github.js"
import * as gitlab from "./gitlab.js"
import type { PrInfo, PrRef } from "./github.js"
import { pollPr as pollGithub, type Poll } from "./pr-watcher.js"

export type { PrInfo, PrRef }
export { boardState, describe } from "./github.js"
export { NotSignedInError }

/**
 * One front for every host. A URL says which one it is: `/pull/12` is GitHub and `/merge_requests/12` is GitLab, so everything
 * that has a URL needs no setting. Each call runs as an account of that host: the one the project was pinned to, else the host's
 * default (see forge/accounts.ts). A call with no account says so, in words a person can act on.
 */

export function parsePr(url: string): PrRef {
  if (/\/merge_requests\/\d+/.test(url)) return gitlab.parseMr(url)
  return github.parsePr(url)
}

/** Where an account is added, shown with "not signed in" errors. The board and the web page both have it. */
const HINT = "Add an account for it on the board (press a), or set THE_BOARD_TOKEN_<HOST>."

export type Context = {
  accounts: AccountStore
  projectID: string | undefined
  fetch?: typeof fetch
}

const apiFor = (context: Context, kind: Kind, host: string): ForgeApi => {
  // The account is looked up on every request, so one added a moment ago is used at once, and one that was refused is dropped.
  let used: { id: string; token: string } | undefined
  return createForgeApi({
    kind,
    host,
    fetch: context.fetch,
    hint: HINT,
    token: async () => {
      const account = context.accounts.resolve(context.projectID, host, kind)
      used = account ? { id: account.id, token: account.token } : undefined
      return account?.token
    },
    rejected: () => used && context.accounts.reject(used.id, used.token),
  })
}

const onGitlab = (ref: PrRef) => ref.kind === "gitlab"
const apiOf = (context: Context, ref: PrRef) => apiFor(context, ref.kind, ref.host)

export const prInfo = (context: Context, url: string): Promise<PrInfo> => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.mrInfo(ref, apiOf(context, ref)) : github.prInfo(ref, apiOf(context, ref))
}

export const pollPr = (context: Context, ref: PrRef): Promise<Poll> => (onGitlab(ref) ? gitlab.pollMr(ref, apiOf(context, ref)) : pollGithub(ref, apiOf(context, ref)))

const logins = new Map<string, Promise<string>>()

/** The account the agents write with on that host, so what it wrote is not reported back as news. Asked once per account and token. */
export const login = (context: Context, ref: PrRef): Promise<string> => {
  const account = context.accounts.resolve(context.projectID, ref.host, ref.kind)
  if (!account) return Promise.reject(new NotSignedInError(`Not signed in to ${ref.host}. ${HINT}`, ref.host))
  if (account.login) return Promise.resolve(account.login)
  const key = `${account.id}:${account.token}`
  let found = logins.get(key)
  if (!found) {
    found = (onGitlab(ref) ? gitlab.whoAmI(apiOf(context, ref)) : github.whoAmI(apiOf(context, ref))).then(
      (name) => (context.accounts.learnLogin(account.id, name), name),
      (error) => (logins.delete(key), Promise.reject(error)),
    )
    logins.set(key, found)
  }
  return found
}

/** Asks the host who a token belongs to. Used to verify a token when an account is added. Throws when the host refuses it. */
export async function verifyToken(kind: Kind, host: string, token: string, fetcher?: typeof fetch): Promise<string> {
  const api = createForgeApi({ kind, host, token: async () => token, fetch: fetcher, hint: "Check the token." })
  return kind === "gitlab" ? gitlab.whoAmI(api) : github.whoAmI(api)
}

export const conversations = (context: Context, url: string, all: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.conversationsMr(ref, all, apiOf(context, ref)) : github.conversations(ref, all, apiOf(context, ref))
}

export const replyToThread = (context: Context, url: string, thread: string, body: string, resolve: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.replyToDiscussion(ref, thread, body, resolve, apiOf(context, ref)) : github.replyToThread(thread, body, resolve, apiOf(context, ref))
}

export const commentOnPr = (context: Context, url: string, body: string) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.commentOnMr(ref, body, apiOf(context, ref)) : github.commentOnPr(ref, body, apiOf(context, ref))
}

export const viewPr = (context: Context, url: string, files: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.viewMr(ref, files, apiOf(context, ref)) : github.viewPr(ref, files, apiOf(context, ref))
}

export const editPr = (context: Context, url: string, input: { title?: string; body?: string }) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.editMr(ref, input, apiOf(context, ref)) : github.editPr(ref, input, apiOf(context, ref))
}

export const closePr = (context: Context, url: string, comment?: string) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.closeMr(ref, comment, apiOf(context, ref)) : github.closePr(ref, comment, apiOf(context, ref))
}

/** The host of a git remote url: `https://host/o/r.git`, `git@host:o/r.git` or `ssh://git@host:22/o/r.git`. */
export function remoteHost(remote: string) {
  const text = remote.trim()
  const url = text.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i)
  if (url) return url[1].toLowerCase()
  const scp = text.match(/^(?:[^@/]+@)?([^:/]+):/)
  return scp ? scp[1].toLowerCase() : undefined
}

/** GitLab when the host says so or is listed as one (a self-hosted one rarely has "gitlab" in its name), else GitHub. */
export function forgeOf(host: string | undefined, gitlabHosts: string[] = []): Kind {
  if (!host) return "github"
  const name = host.toLowerCase()
  return name.includes("gitlab") || gitlabHosts.some((h) => h.toLowerCase() === name) ? "gitlab" : "github"
}

/** The URL of a folder's origin remote, or undefined when it has none or is not a repository. */
export const gitOrigin = (cwd: string) => git(cwd, ["remote", "get-url", "origin"])

const git = (cwd: string, args: string[]) =>
  new Promise<string | undefined>((resolve) => execFile("git", args, { cwd, timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error ? undefined : stdout.toString().trim() || undefined)))

/** Every remote of a folder with its url. */
async function remotesOf(cwd: string): Promise<Record<string, string>> {
  const names = ((await git(cwd, ["remote"])) ?? "").split("\n").map((n) => n.trim()).filter(Boolean)
  const found: Record<string, string> = {}
  for (const name of names) {
    const url = await git(cwd, ["remote", "get-url", name])
    if (url) found[name] = url
  }
  return found
}

/** The result of opening a request: its address, and what the board chose that the caller should know. */
export type Opened = { url: string; notes: string[] }

export async function createPr(
  context: Context,
  input: { title: string; body: string; base?: string; head?: string; draft?: boolean; repo?: string },
  cwd: string,
  gitlabHosts: string[] = [],
): Promise<Opened> {
  const remotes = await remotesOf(cwd)
  // The head is the branch asked for, else the one the folder is on. "owner:branch" names a branch of a fork and is passed through.
  const asked = input.head?.trim()
  const branch = asked || (await git(cwd, ["branch", "--show-current"]))
  const plain = branch && !branch.includes(":") ? branch : undefined
  const tracking = plain ? await git(cwd, ["config", `branch.${plain}.remote`]) : undefined
  const pushedTo: string[] = []
  if (plain) for (const name of Object.keys(remotes)) if (await git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${name}/${plain}`])) pushedTo.push(name)
  const chosen = chooseTarget({ remotes, branch: plain, tracking, pushedTo, repo: input.repo })
  const kind = forgeOf(chosen.target.host, gitlabHosts)
  const api = apiFor(context, kind, chosen.target.host)
  const head = branch?.includes(":") ? branch : chosen.head?.owner ? `${chosen.head.owner}:${chosen.head.branch}` : chosen.head?.branch
  const where = { path: chosen.target.path, branch: head }
  const url = kind === "gitlab" ? await gitlab.createMr({ ...input, head: undefined }, { path: where.path, branch: chosen.head?.branch }, api) : await github.createPr({ ...input, head: undefined }, where, api)
  return { url, notes: chosen.notes }
}
