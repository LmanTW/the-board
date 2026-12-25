import { execFile } from "node:child_process"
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

export function gh(args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      { cwd: options.cwd, timeout: options.timeoutMs ?? 60_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).toString().trim()
          reject(new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${detail}`))
          return
        }
        resolve(stdout.toString().trim())
      },
    )
  })
}

const FAILED = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ERROR"]

export async function prInfo(url: string): Promise<PrInfo> {
  const ref = parsePr(url)
  const raw = await gh([
    "pr",
    "view",
    ref.url,
    "--json",
    "number,title,url,state,isDraft,mergeable,reviewDecision,reviews,statusCheckRollup,headRefName,baseRefName,createdAt",
  ])
  const data = JSON.parse(raw)
  const latest = new Map<string, string>()
  for (const review of (data.reviews ?? []) as { author?: { login?: string } | null; state: string }[])
    if (!["COMMENTED", "PENDING", "DISMISSED"].includes(review.state)) latest.set(review.author?.login ?? "", review.state)
  const changesRequested = [...latest.values()].includes("CHANGES_REQUESTED")
  const checks = { total: 0, pass: 0, fail: 0, pending: 0, approval: 0, failing: [] as string[] }
  for (const item of (data.statusCheckRollup ?? []) as Record<string, string>[]) {
    checks.total++
    const result = item.conclusion || item.state || ""
    if (item.status === "WAITING" || result === "ACTION_REQUIRED") checks.approval++
    else if (FAILED.includes(result)) {
      checks.fail++
      checks.failing.push(item.name ?? item.context ?? "unnamed check")
    } else if ((item.status && item.status !== "COMPLETED") || item.state === "PENDING" || item.state === "EXPECTED") checks.pending++
    else checks.pass++
  }
  return {
    url: ref.url,
    number: data.number,
    title: data.title,
    state: data.state,
    draft: Boolean(data.isDraft),
    mergeable: data.mergeable ?? "UNKNOWN",
    review: data.reviewDecision || (changesRequested ? "CHANGES_REQUESTED" : "NONE"),
    head: data.headRefName,
    base: data.baseRefName,
    createdAt: Date.parse(data.createdAt) || Date.now(),
    checks,
  }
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

let cachedLogin: Promise<string> | undefined
export const login = () => (cachedLogin ??= gh(["api", "user", "--jq", ".login"]).catch((error) => {
  cachedLogin = undefined
  throw error
}))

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

export async function conversations(url: string, all: boolean) {
  const ref = parsePr(url)
  const raw = await gh([
    "api",
    "graphql",
    "--hostname",
    ref.host,
    "-f",
    `query=${THREADS}`,
    "-f",
    `owner=${ref.owner}`,
    "-f",
    `name=${ref.repo}`,
    "-F",
    `number=${ref.number}`,
  ])
  const pr = JSON.parse(raw).data.repository.pullRequest as {
    reviewThreads: { nodes: { id: string; isResolved: boolean; isOutdated: boolean; path: string; line: number | null; comments: { nodes: Entry[] } }[] }
    comments: { nodes: Entry[] }
    reviews: { nodes: (Entry & { state: string })[] }
  }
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

const REPLY = `mutation($thread:ID!,$body:String!){ addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread, body:$body}){ comment{ url } } }`
const RESOLVE = `mutation($thread:ID!){ resolveReviewThread(input:{threadId:$thread}){ thread{ isResolved } } }`

export async function replyToThread(url: string, thread: string, body: string, resolve: boolean) {
  const ref = parsePr(url)
  const base = ["api", "graphql", "--hostname", ref.host]
  const out = JSON.parse(await gh([...base, "-f", `query=${REPLY}`, "-f", `thread=${thread}`, "-f", `body=${body}`]))
  const link = out.data.addPullRequestReviewThreadReply.comment.url as string
  if (resolve) await gh([...base, "-f", `query=${RESOLVE}`, "-f", `thread=${thread}`])
  return { link, resolved: resolve }
}

export async function createPr(
  input: { title: string; body: string; base?: string; head?: string; draft?: boolean },
  cwd: string,
) {
  const args = ["pr", "create", "--title", input.title, "--body", input.body]
  if (input.base) args.push("--base", input.base)
  if (input.head) args.push("--head", input.head)
  if (input.draft) args.push("--draft")
  const out = await gh(args, { cwd, timeoutMs: 120_000 })
  const url = out.match(/https?:\/\/\S+\/pull\/\d+/)?.[0]
  if (!url) throw new Error(`gh pr create did not print a PR url: ${out}`)
  return url
}

export async function commentOnPr(url: string, body: string) {
  return gh(["pr", "comment", parsePr(url).url, "--body", body])
}

type Named = { login?: string; name?: string } | null

export async function viewPr(url: string, files: boolean) {
  const ref = parsePr(url)
  const fields = [
    "number,title,body,url,state,isDraft,author,labels,assignees,reviewRequests,latestReviews",
    "baseRefName,headRefName,createdAt,updatedAt,mergedAt,closedAt,additions,deletions,changedFiles,milestone",
    files ? "files" : "",
  ]
    .filter(Boolean)
    .join(",")
  const data = JSON.parse(await gh(["pr", "view", ref.url, "--json", fields]))
  const who = (item: Named) => item?.login ?? item?.name ?? "unknown"
  const list = (items: Named[] | undefined) => (items?.length ? items.map(who).join(", ") : "none")
  const reviews = (data.latestReviews ?? []) as { author: Named; state: string }[]
  const dates = [
    `created ${data.createdAt}`,
    `updated ${data.updatedAt}`,
    data.mergedAt ? `merged ${data.mergedAt}` : "",
    data.closedAt && !data.mergedAt ? `closed ${data.closedAt}` : "",
  ].filter(Boolean)
  const lines = [
    `#${data.number} ${data.title} (${data.state}${data.isDraft ? ", draft" : ""})`,
    data.url,
    `Author: ${who(data.author)}`,
    `Branches: ${data.headRefName} -> ${data.baseRefName}`,
    `Labels: ${(data.labels ?? []).map((l: { name: string }) => l.name).join(", ") || "none"}`,
    `Assignees: ${list(data.assignees)}`,
    `Review requested from: ${list(data.reviewRequests)}`,
    `Latest reviews: ${reviews.length ? reviews.map((r) => `${who(r.author)} ${r.state}`).join(", ") : "none"}`,
    data.milestone?.title ? `Milestone: ${data.milestone.title}` : "",
    `Changes: ${data.changedFiles} files, +${data.additions} -${data.deletions}`,
    `Dates: ${dates.join(", ")}`,
  ].filter(Boolean)
  if (files) {
    const changed = (data.files ?? []) as { path: string; additions: number; deletions: number }[]
    lines.push("", `Files (${changed.length}):`, ...changed.map((f) => `  ${f.path} (+${f.additions} -${f.deletions})`))
  }
  lines.push("", "Description:", (data.body ?? "").trim() || "(empty)")
  return lines.join("\n")
}

export async function editPr(url: string, input: { title?: string; body?: string }) {
  const args = ["pr", "edit", parsePr(url).url]
  if (input.title !== undefined) {
    const name = input.title.trim()
    if (!name) throw new Error("the title must not be empty")
    if (name.includes("\n")) throw new Error("the title must be a single line")
    args.push("--title", name)
  }
  if (input.body !== undefined) args.push("--body", input.body)
  if (args.length === 3) throw new Error("pass a title, a body or both")
  return gh(args)
}

export async function closePr(url: string, comment?: string) {
  const args = ["pr", "close", parsePr(url).url]
  if (comment?.trim()) args.push("--comment", comment)
  return gh(args)
}
