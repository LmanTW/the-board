import { execFile } from "node:child_process"
import * as github from "./github.js"
import * as gitlab from "./gitlab.js"
import type { PrInfo, PrRef } from "./github.js"
import { pollPr as pollGithub, type Poll } from "./pr-watcher.js"

export type { PrInfo, PrRef }
export { boardState, describe } from "./github.js"

/**
 * One front for the two hosts. A URL says which one it is: `/pull/12` is GitHub and `/merge_requests/12` is GitLab, so
 * everything that has a URL needs no setting. Only opening a new request has none, and looks at the git remote.
 */
export function parsePr(url: string): PrRef {
  if (/\/merge_requests\/\d+/.test(url)) return gitlab.parseMr(url)
  return github.parsePr(url)
}

const onGitlab = (ref: PrRef) => ref.kind === "gitlab"

export const prInfo = (url: string): Promise<PrInfo> => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.mrInfo(ref) : github.prInfo(ref.url)
}

export const pollPr = (ref: PrRef): Promise<Poll> => (onGitlab(ref) ? gitlab.pollMr(ref) : pollGithub(ref))

/** The account the agents write with on that host, so what it wrote is not reported back as news. */
export const login = (ref: PrRef): Promise<string> => (onGitlab(ref) ? gitlab.loginGl(ref.host) : github.login())

export const conversations = (url: string, all: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.conversationsMr(ref, all) : github.conversations(ref.url, all)
}

export const replyToThread = (url: string, thread: string, body: string, resolve: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.replyToDiscussion(ref, thread, body, resolve) : github.replyToThread(ref.url, thread, body, resolve)
}

export const commentOnPr = async (url: string, body: string) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.commentOnMr(ref, body) : github.commentOnPr(ref.url, body)
}

export const viewPr = (url: string, files: boolean) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.viewMr(ref, files) : github.viewPr(ref.url, files)
}

export const editPr = (url: string, input: { title?: string; body?: string }) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.editMr(ref, input) : github.editPr(ref.url, input)
}

export const closePr = (url: string, comment?: string) => {
  const ref = parsePr(url)
  return onGitlab(ref) ? gitlab.closeMr(ref, comment) : github.closePr(ref.url, comment)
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
export function forgeOf(host: string | undefined, gitlabHosts: string[] = []): "github" | "gitlab" {
  if (!host) return "github"
  const name = host.toLowerCase()
  return name.includes("gitlab") || gitlabHosts.some((h) => h.toLowerCase() === name) ? "gitlab" : "github"
}

const originOf = (cwd: string) =>
  new Promise<string | undefined>((resolve) =>
    execFile("git", ["remote", "get-url", "origin"], { cwd, timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout.toString().trim())),
  )

export async function createPr(
  input: { title: string; body: string; base?: string; head?: string; draft?: boolean },
  cwd: string,
  gitlabHosts: string[] = [],
) {
  const host = remoteHost((await originOf(cwd)) ?? "")
  return forgeOf(host, gitlabHosts) === "gitlab" ? gitlab.createMr(input, cwd) : github.createPr(input, cwd)
}
