import type { ForgeApi } from "./forge/http.js"
import { checkState } from "./pr-watcher.js"
import type { StateID } from "./states.js"

/** `kind` says which host the pull request (GitHub) or merge request (GitLab) lives on. `owner` is the whole namespace, which on GitLab may have subgroups. */
export type PrRef = { kind: "github" | "gitlab"; host: string; owner: string; repo: string; number: number; url: string }

export type PrInfo = {
  url: string
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  draft: boolean
  mergeable: string
  review: string
  head: string
  base: string
  createdAt: number
  checks: { total: number; pass: number; fail: number; pending: number; approval: number; failing: string[] }
}

const NEW_PR_GRACE_MS = 5 * 60 * 1000

export function parsePr(url: string): PrRef {
  const match = url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
  if (!match) throw new Error(`not a GitHub pull request or GitLab merge request url: ${url}`)
  const [, host, owner, repo, number] = match
  return { kind: "github", host, owner, repo, number: Number(number), url: `https://${host}/${owner}/${repo}/pull/${number}` }
}

type Raw = Record<string, any>
const nodes = (list: Raw | null | undefined): Raw[] => list?.nodes ?? []
const login = (user: Raw | null | undefined) => user?.login ?? user?.name ?? "unknown"

const INFO = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){
  number title url state isDraft mergeable reviewDecision headRefName baseRefName createdAt
  reviews(last:100){ nodes{ author{login} state } }
  commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100){ nodes{ __typename ... on CheckRun{ name status conclusion } ... on StatusContext{ context state } } } } } } }
} } }`

async function readPull(api: ForgeApi, ref: PrRef, query: string): Promise<Raw> {
  const json = await api.graphql(query, { owner: ref.owner, name: ref.repo, number: ref.number })
  const pull = json.data?.repository?.pullRequest
  if (!pull) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  return pull
}

/** What the board needs of a pull request. Pure, so it can be tested. */
export function readPrInfo(pull: Raw, ref: PrRef): PrInfo {
  const latest = new Map<string, string>()
  for (const review of nodes(pull.reviews)) if (!["COMMENTED", "PENDING", "DISMISSED"].includes(review.state)) latest.set(review.author?.login ?? "", review.state)
  const changesRequested = [...latest.values()].includes("CHANGES_REQUESTED")
  const checks = { total: 0, pass: 0, fail: 0, pending: 0, approval: 0, failing: [] as string[] }
  const contexts = nodes(pull.commits?.nodes?.[0] ? { nodes: pull.commits.nodes[0].commit?.statusCheckRollup?.contexts?.nodes } : undefined)
  for (const item of contexts) {
    checks.total++
    const state = checkState(item)
    if (state === "fail") checks.failing.push(String(item.name ?? item.context ?? "unnamed check"))
    checks[state]++
  }
  return {
    url: ref.url,
    number: pull.number,
    title: pull.title,
    state: pull.state,
    draft: Boolean(pull.isDraft),
    mergeable: pull.mergeable ?? "UNKNOWN",
    review: pull.reviewDecision || (changesRequested ? "CHANGES_REQUESTED" : "NONE"),
    head: pull.headRefName,
    base: pull.baseRefName,
    createdAt: Date.parse(pull.createdAt) || Date.now(),
    checks,
  }
}

export async function prInfo(ref: PrRef, api: ForgeApi): Promise<PrInfo> {
  return readPrInfo(await readPull(api, ref, INFO), ref)
}

export function boardState(info: PrInfo): StateID | undefined {
  if (info.state !== "OPEN") return undefined
  if (info.mergeable === "CONFLICTING") return "resolving_conflicts"
  if (info.checks.approval > 0) return "waiting_human"
  if (info.checks.fail > 0) return "fixing_ci"
  if (info.review === "CHANGES_REQUESTED") return "addressing_review"
  const young = Date.now() - info.createdAt < NEW_PR_GRACE_MS
  if (info.checks.pending > 0 || (info.checks.total === 0 && young)) return "waiting_ci"
  if (info.review === "APPROVED") return "ready_to_merge"
  return "waiting_review"
}

export function describe(info: PrInfo, state: string | undefined) {
  const checks = info.checks
  const ci =
    checks.total === 0
      ? "no checks reported"
      : [
          checks.pass ? `${checks.pass} passed` : "",
          checks.fail ? `${checks.fail} failed (${checks.failing.join(", ")})` : "",
          checks.pending ? `${checks.pending} pending` : "",
          checks.approval ? `${checks.approval} waiting for someone to approve the run` : "",
        ]
          .filter(Boolean)
          .join(", ")
  return [
    `#${info.number} ${info.title} (${info.state}${info.draft ? ", draft" : ""}) ${info.head} -> ${info.base}`,
    `Board: ${state ?? "removed from the board"}`,
    `CI: ${ci}`,
    `Review: ${info.review}`,
    `Mergeable: ${info.mergeable}`,
    info.url,
  ].join("\n")
}

/** The account the token belongs to. */
export async function whoAmI(api: ForgeApi): Promise<string> {
  const user = await api.rest("GET", "user")
  if (!user?.login) throw new Error("GitHub did not say who the token belongs to.")
  return String(user.login)
}

const THREADS = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ pullRequest(number:$number){
    reviewThreads(first:100){ nodes{ id isResolved isOutdated path line comments(first:50){ nodes{ author{login} body createdAt } } } }
    comments(first:100){ nodes{ author{login} body createdAt } }
    reviews(first:100){ nodes{ author{login} state body createdAt } }
  } }
}`

type Author = { login?: string } | null
type Entry = { author: Author; body: string; createdAt: string }

const clipBody = (body: string) => {
  const flat = body.trim()
  return flat.length > 1500 ? `${flat.slice(0, 1500)}… (cut)` : flat
}

export function renderConversations(
  pr: {
    reviewThreads: { nodes: { id: string; isResolved: boolean; isOutdated: boolean; path: string; line: number | null; comments: { nodes: Entry[] } }[] }
    comments: { nodes: Entry[] }
    reviews: { nodes: (Entry & { state: string })[] }
  },
  all: boolean,
) {
  const who = (author: Author) => author?.login ?? "unknown"
  const threads = pr.reviewThreads.nodes.filter((t) => all || !t.isResolved)
  const lines: string[] = []
  lines.push(`Review threads (${threads.length}${all ? "" : " unresolved"}):`)
  if (threads.length === 0) lines.push("  none")
  for (const thread of threads) {
    lines.push(`- thread ${thread.id} ${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.isResolved ? " [resolved]" : ""}${thread.isOutdated ? " [outdated]" : ""}`)
    for (const comment of thread.comments.nodes) lines.push(`    ${who(comment.author)}: ${clipBody(comment.body).replaceAll("\n", "\n      ")}`)
  }
  const reviews = pr.reviews.nodes.filter((r) => r.body.trim() || r.state !== "COMMENTED")
  lines.push("", `Reviews (${reviews.length}):`)
  if (reviews.length === 0) lines.push("  none")
  for (const review of reviews) lines.push(`- ${who(review.author)} ${review.state}${review.body.trim() ? `: ${clipBody(review.body).replaceAll("\n", "\n    ")}` : ""}`)
  lines.push("", `Comments (${pr.comments.nodes.length}):`)
  if (pr.comments.nodes.length === 0) lines.push("  none")
  for (const comment of pr.comments.nodes) lines.push(`- ${who(comment.author)}: ${clipBody(comment.body).replaceAll("\n", "\n    ")}`)
  return lines.join("\n")
}

export async function conversations(ref: PrRef, all: boolean, api: ForgeApi) {
  return renderConversations((await readPull(api, ref, THREADS)) as Parameters<typeof renderConversations>[0], all)
}

const REPLY = `mutation($thread:ID!,$body:String!){ addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread, body:$body}){ comment{ url } } }`
const RESOLVE = `mutation($thread:ID!){ resolveReviewThread(input:{threadId:$thread}){ thread{ isResolved } } }`

export async function replyToThread(thread: string, body: string, resolve: boolean, api: ForgeApi) {
  const out = await api.graphql(REPLY, { thread, body })
  const link = out.data.addPullRequestReviewThreadReply.comment.url as string
  if (resolve) await api.graphql(RESOLVE, { thread })
  return { link, resolved: resolve }
}

/** The repository a git remote url points at: `https://host/owner/repo.git`, `git@host:owner/repo.git`, `ssh://git@host:22/owner/repo`. */
export function remotePath(remote: string): { host: string; path: string } | undefined {
  const text = remote.trim()
  const url = text.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i)
  const scp = text.match(/^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/)
  const match = url ?? scp
  if (!match) return undefined
  const path = match[2].replace(/\.git$/, "").replace(/^\/+|\/+$/g, "")
  return path.includes("/") ? { host: match[1].toLowerCase(), path } : undefined
}

export type NewPr = { title: string; body: string; base?: string; head?: string; draft?: boolean }

/** `where` is the repository and the branch the folder is on, read from git. */
export async function createPr(input: NewPr, where: { path: string; branch: string | undefined }, api: ForgeApi) {
  const head = input.head ?? where.branch
  if (!head) throw new Error("There is no branch to open the pull request from: pass `head`, or check out a branch.")
  const base = input.base ?? ((await api.rest("GET", `repos/${where.path}`)).default_branch as string | undefined)
  if (!base) throw new Error("Could not find the repository's default branch: pass `base`.")
  const made = await api.rest("POST", `repos/${where.path}/pulls`, { title: input.title, body: input.body, head, base, draft: input.draft === true })
  const url = made?.html_url as string | undefined
  if (!url) throw new Error("GitHub did not return the pull request's address.")
  return url
}

export async function commentOnPr(ref: PrRef, body: string, api: ForgeApi) {
  const made = await api.rest("POST", `repos/${ref.owner}/${ref.repo}/issues/${ref.number}/comments`, { body })
  return (made?.html_url as string | undefined) ?? ref.url
}

const VIEW = `query($owner:String!,$name:String!,$number:Int!,$files:Boolean!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){
  number title body url state isDraft author{login} baseRefName headRefName createdAt updatedAt mergedAt closedAt additions deletions changedFiles milestone{title}
  labels(first:50){ nodes{ name } }
  assignees(first:20){ nodes{ login } }
  reviewRequests(first:20){ nodes{ requestedReviewer{ __typename ... on User{ login } ... on Team{ name } } } }
  latestReviews(first:20){ nodes{ author{login} state } }
  files(first:100) @include(if:$files){ nodes{ path additions deletions } }
} } }`

export function renderView(data: Raw, files: boolean): string {
  const list = (items: string[]) => (items.length ? items.join(", ") : "none")
  const reviews = nodes(data.latestReviews)
  const dates = [`created ${data.createdAt}`, `updated ${data.updatedAt}`, data.mergedAt ? `merged ${data.mergedAt}` : "", data.closedAt && !data.mergedAt ? `closed ${data.closedAt}` : ""].filter(Boolean)
  const lines = [
    `#${data.number} ${data.title} (${data.state}${data.isDraft ? ", draft" : ""})`,
    data.url,
    `Author: ${login(data.author)}`,
    `Branches: ${data.headRefName} -> ${data.baseRefName}`,
    `Labels: ${nodes(data.labels).map((l) => l.name).join(", ") || "none"}`,
    `Assignees: ${list(nodes(data.assignees).map(login))}`,
    `Review requested from: ${list(nodes(data.reviewRequests).map((r) => login(r.requestedReviewer)))}`,
    `Latest reviews: ${reviews.length ? reviews.map((r) => `${login(r.author)} ${r.state}`).join(", ") : "none"}`,
    data.milestone?.title ? `Milestone: ${data.milestone.title}` : "",
    `Changes: ${data.changedFiles} files, +${data.additions} -${data.deletions}`,
    `Dates: ${dates.join(", ")}`,
  ].filter(Boolean)
  if (files) {
    const changed = nodes(data.files)
    lines.push("", `Files (${changed.length}):`, ...changed.map((f) => `  ${f.path} (+${f.additions} -${f.deletions})`))
  }
  lines.push("", "Description:", (data.body ?? "").trim() || "(empty)")
  return lines.join("\n")
}

export async function viewPr(ref: PrRef, files: boolean, api: ForgeApi) {
  const json = await api.graphql(VIEW, { owner: ref.owner, name: ref.repo, number: ref.number, files })
  const pull = json.data?.repository?.pullRequest
  if (!pull) throw new Error(`pull request not found, or no access to it: ${ref.url}`)
  return renderView(pull, files)
}

export async function editPr(ref: PrRef, input: { title?: string; body?: string }, api: ForgeApi) {
  const change: Record<string, string> = {}
  if (input.title !== undefined) {
    const name = input.title.trim()
    if (!name) throw new Error("the title must not be empty")
    if (name.includes("\n")) throw new Error("the title must be a single line")
    change.title = name
  }
  if (input.body !== undefined) change.body = input.body
  if (Object.keys(change).length === 0) throw new Error("pass a title, a body or both")
  await api.rest("PATCH", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, change)
  return ref.url
}

export async function closePr(ref: PrRef, comment: string | undefined, api: ForgeApi) {
  if (comment?.trim()) await commentOnPr(ref, comment, api)
  await api.rest("PATCH", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, { state: "closed" })
  return ref.url
}
