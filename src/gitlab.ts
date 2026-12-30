import type { ForgeApi } from "./forge/http.js"
import type { PrInfo, PrRef } from "./github.js"
import { clip, type Check, type CheckState, type Item, type Poll } from "./pr-watcher.js"

type Raw = Record<string, any>

/** `https://host/group/subgroup/project/-/merge_requests/12`, also the older form without `/-/`. */
export function parseMr(url: string): PrRef {
  const match = url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .match(/^https?:\/\/([^/]+)\/(.+?)(?:\/-)?\/merge_requests\/(\d+)(?:\/|$)/)
  const segments = match?.[2].split("/").filter(Boolean) ?? []
  if (!match || segments.length < 2) throw new Error(`not a GitLab merge request url: ${url}`)
  const [, host, , number] = match
  const repo = segments[segments.length - 1]
  const owner = segments.slice(0, -1).join("/")
  return { kind: "gitlab", host, owner, repo, number: Number(number), url: `https://${host}/${owner}/${repo}/-/merge_requests/${number}` }
}

const projectPath = (ref: PrRef) => encodeURIComponent(`${ref.owner}/${ref.repo}`)
const mrPath = (ref: PrRef) => `projects/${projectPath(ref)}/merge_requests/${ref.number}`

const CORE = `iid title webUrl state draft createdAt sourceBranch targetBranch diffHeadSha conflicts detailedMergeStatus approved
  author{ username }
  approvedBy{ nodes{ username } }
  reviewers{ nodes{ username mergeRequestInteraction{ reviewState } } }
  headPipeline{ status jobs(first:100){ nodes{ name status allowFailure } } }`
const DISCUSSIONS = `discussions(first:100){ nodes{ id resolvable resolved notes(first:100){ nodes{ id body system author{ username } position{ newPath oldPath newLine oldLine } } } } }`
const VIEW = `description updatedAt mergedAt closedAt labels{ nodes{ title } } assignees{ nodes{ username } } milestone{ title } diffStatsSummary{ additions deletions fileCount }`
const FILES = `diffStats{ path additions deletions }`

async function readMr(ref: PrRef, extra: string, api: ForgeApi): Promise<Raw> {
  const query = `query($path:ID!,$iid:String!){ project(fullPath:$path){ mergeRequest(iid:$iid){ ${CORE} ${extra} } } }`
  const json = await api.graphql(query, { path: `${ref.owner}/${ref.repo}`, iid: String(ref.number) })
  const mr = json.data?.project?.mergeRequest
  if (!mr) throw new Error(`merge request not found, or no access to it: ${ref.url}`)
  return mr
}

const STATES: Record<string, PrInfo["state"]> = { opened: "OPEN", locked: "OPEN", closed: "CLOSED", merged: "MERGED" }
const nodes = (list: Raw | null | undefined): Raw[] => list?.nodes ?? []
const who = (user: Raw | null | undefined) => user?.username ?? "unknown"

/** GitLab's answer for one job: it only counts when it can fail the pipeline. A manual job waits for a person, and only blocks a blocked pipeline. */
export function jobState(job: Raw, blocked: boolean): CheckState | undefined {
  switch (String(job.status).toUpperCase()) {
    case "SUCCESS":
      return "pass"
    case "FAILED":
      return job.allowFailure ? "pass" : "fail"
    case "CANCELED":
    case "CANCELING":
      return "fail"
    case "MANUAL":
      return blocked ? "approval" : undefined
    case "SKIPPED":
      return undefined
    default:
      return "pending"
  }
}

export function readChecks(pipeline: Raw | null | undefined): Check[] {
  if (!pipeline) return []
  const blocked = String(pipeline.status).toUpperCase() === "MANUAL"
  const checks: Check[] = []
  for (const job of nodes(pipeline.jobs)) {
    const state = jobState(job, blocked)
    if (state) checks.push({ name: String(job.name ?? "unnamed job"), state })
  }
  return checks.toSorted((a, b) => a.name.localeCompare(b.name))
}

/** The review decision in GitHub's words: someone asked for changes, or the approvals the project needs are there, or neither. */
export function readDecision(mr: Raw) {
  if (nodes(mr.reviewers).some((r) => r.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES")) return "CHANGES_REQUESTED"
  return mr.approved === true && nodes(mr.approvedBy).length > 0 ? "APPROVED" : "NONE"
}

const mergeable = (mr: Raw) => (mr.conflicts ? "CONFLICTING" : ["CHECKING", "UNCHECKED"].includes(String(mr.detailedMergeStatus).toUpperCase()) ? "UNKNOWN" : "MERGEABLE")

export function readMrInfo(mr: Raw, ref: PrRef): PrInfo {
  const checks = { total: 0, pass: 0, fail: 0, pending: 0, approval: 0, failing: [] as string[] }
  for (const check of readChecks(mr.headPipeline)) {
    checks.total++
    if (check.state === "fail") checks.failing.push(check.name)
    checks[check.state]++
  }
  return {
    url: ref.url,
    number: Number(mr.iid),
    title: mr.title,
    state: STATES[String(mr.state)] ?? "OPEN",
    draft: Boolean(mr.draft),
    mergeable: mergeable(mr),
    review: readDecision(mr),
    head: mr.sourceBranch,
    base: mr.targetBranch,
    createdAt: Date.parse(mr.createdAt) || Date.now(),
    checks,
  }
}

export async function mrInfo(ref: PrRef, api: ForgeApi) {
  return readMrInfo(await readMr(ref, "", api), ref)
}

/** What a poll of the watcher needs. Pure, so it can be tested. */
export function readMrPoll(mr: Raw): Poll {
  const items: Item[] = []
  for (const discussion of nodes(mr.discussions)) {
    const notes = nodes(discussion.notes)
    const position = notes[0]?.position
    const path: string | undefined = position?.newPath ?? position?.oldPath ?? undefined
    for (const note of notes) {
      if (note.system) continue
      items.push({ id: note.id, kind: path ? "reply" : "comment", author: who(note.author), text: clip(note.body), path })
    }
  }
  return {
    snapshot: {
      state: STATES[String(mr.state)] ?? "OPEN",
      draft: Boolean(mr.draft),
      head: mr.diffHeadSha ?? "",
      mergeable: mergeable(mr),
      decision: readDecision(mr),
      seen: items.map((i) => i.id),
    },
    items,
    checks: readChecks(mr.headPipeline),
    pr: { number: Number(mr.iid), title: mr.title, url: mr.webUrl, base: mr.targetBranch },
  }
}

export async function pollMr(ref: PrRef, api: ForgeApi): Promise<Poll> {
  return readMrPoll(await readMr(ref, DISCUSSIONS, api))
}

/** The account the token belongs to. */
export async function whoAmI(api: ForgeApi): Promise<string> {
  const user = await api.rest("GET", "user")
  if (!user?.username) throw new Error("GitLab did not say who the token belongs to.")
  return String(user.username)
}

const threadId = (id: string) => id.replace(/^gid:\/\/gitlab\/Discussion\//, "")

const flat = (body: string) => clip(body).replaceAll("\n", "\n    ")

export function renderConversations(mr: Raw, all: boolean): string {
  const discussions = nodes(mr.discussions)
  const talk = (d: Raw) => nodes(d.notes).filter((n) => !n.system)
  const threads = discussions.filter((d) => d.resolvable && talk(d).length > 0 && (all || !d.resolved))
  const lines: string[] = [`Review threads (${threads.length}${all ? "" : " unresolved"}):`]
  if (threads.length === 0) lines.push("  none")
  for (const thread of threads) {
    const position = nodes(thread.notes)[0]?.position
    const path = position?.newPath ?? position?.oldPath
    const line = position?.newLine ?? position?.oldLine
    lines.push(`- thread ${threadId(thread.id)} ${path ?? "(general)"}${line ? `:${line}` : ""}${thread.resolved ? " [resolved]" : ""}`)
    for (const note of talk(thread)) lines.push(`    ${who(note.author)}: ${clip(note.body).replaceAll("\n", "\n      ")}`)
  }
  const reviews = [
    ...nodes(mr.approvedBy).map((u) => `- ${who(u)} APPROVED`),
    ...nodes(mr.reviewers)
      .filter((r) => r.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES")
      .map((r) => `- ${who(r)} CHANGES_REQUESTED`),
  ]
  lines.push("", `Reviews (${reviews.length}):`)
  if (reviews.length === 0) lines.push("  none")
  lines.push(...reviews)
  const comments = discussions.filter((d) => !d.resolvable).flatMap(talk)
  lines.push("", `Comments (${comments.length}):`)
  if (comments.length === 0) lines.push("  none")
  for (const note of comments) lines.push(`- ${who(note.author)}: ${flat(note.body)}`)
  return lines.join("\n")
}

export async function conversationsMr(ref: PrRef, all: boolean, api: ForgeApi) {
  return renderConversations(await readMr(ref, DISCUSSIONS, api), all)
}

export function renderView(mr: Raw, files: boolean): string {
  const list = (items: Raw[]) => (items.length ? items.map(who).join(", ") : "none")
  const state = String(STATES[String(mr.state)] ?? "OPEN")
  const reviews = [
    ...nodes(mr.approvedBy).map((u) => `${who(u)} APPROVED`),
    ...nodes(mr.reviewers).filter((r) => r.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES").map((r) => `${who(r)} CHANGES_REQUESTED`),
  ]
  const dates = [`created ${mr.createdAt}`, `updated ${mr.updatedAt}`, mr.mergedAt ? `merged ${mr.mergedAt}` : "", mr.closedAt && !mr.mergedAt ? `closed ${mr.closedAt}` : ""].filter(Boolean)
  const summary = mr.diffStatsSummary
  const lines = [
    `#${mr.iid} ${mr.title} (${state}${mr.draft ? ", draft" : ""})`,
    mr.webUrl,
    `Author: ${who(mr.author)}`,
    `Branches: ${mr.sourceBranch} -> ${mr.targetBranch}`,
    `Labels: ${nodes(mr.labels).map((l) => l.title).join(", ") || "none"}`,
    `Assignees: ${list(nodes(mr.assignees))}`,
    `Review requested from: ${list(nodes(mr.reviewers))}`,
    `Latest reviews: ${reviews.length ? reviews.join(", ") : "none"}`,
    mr.milestone?.title ? `Milestone: ${mr.milestone.title}` : "",
    summary ? `Changes: ${summary.fileCount} files, +${summary.additions} -${summary.deletions}` : "",
    `Dates: ${dates.join(", ")}`,
  ].filter(Boolean)
  if (files) {
    const changed = nodes({ nodes: mr.diffStats })
    lines.push("", `Files (${changed.length}):`, ...changed.map((f) => `  ${f.path} (+${f.additions} -${f.deletions})`))
  }
  lines.push("", "Description:", (mr.description ?? "").trim() || "(empty)")
  return lines.join("\n")
}

export async function viewMr(ref: PrRef, files: boolean, api: ForgeApi) {
  return renderView(await readMr(ref, `${VIEW} ${files ? FILES : ""}`, api), files)
}

export type NewMr = { title: string; body: string; base?: string; head?: string; draft?: boolean }

/** `where` is the project and the branch the folder is on, read from git. A draft is a title that starts with "Draft:", which is how GitLab marks one. */
export async function createMr(input: NewMr, where: { path: string; branch: string | undefined }, api: ForgeApi) {
  const head = input.head ?? where.branch
  if (!head) throw new Error("There is no branch to open the merge request from: pass `head`, or check out a branch.")
  const project = encodeURIComponent(where.path)
  const base = input.base ?? ((await api.rest("GET", `projects/${project}`)).default_branch as string | undefined)
  if (!base) throw new Error("Could not find the project's default branch: pass `base`.")
  const title = input.draft && !/^(draft|wip):/i.test(input.title.trim()) ? `Draft: ${input.title}` : input.title
  const made = await api.rest("POST", `projects/${project}/merge_requests`, { source_branch: head, target_branch: base, title, description: input.body })
  const url = made?.web_url as string | undefined
  if (!url) throw new Error("GitLab did not return the merge request's address.")
  return url
}

/** Returns the link of the new comment. */
export async function commentOnMr(ref: PrRef, body: string, api: ForgeApi) {
  const note = await api.rest("POST", `${mrPath(ref)}/notes`, { body })
  return `${ref.url}#note_${note.id}`
}

export async function replyToDiscussion(ref: PrRef, thread: string, body: string, resolve: boolean, api: ForgeApi) {
  const id = threadId(thread.trim())
  if (!/^[0-9a-f]{8,64}$/i.test(id)) throw new Error(`"${thread}" is not a thread id: take it from pr_conversations.`)
  const note = await api.rest("POST", `${mrPath(ref)}/discussions/${id}/notes`, { body })
  if (resolve) await api.rest("PUT", `${mrPath(ref)}/discussions/${id}`, { resolved: true })
  return { link: `${ref.url}#note_${note.id}`, resolved: resolve }
}

export async function editMr(ref: PrRef, input: { title?: string; body?: string }, api: ForgeApi) {
  const change: Record<string, string> = {}
  if (input.title !== undefined) {
    const name = input.title.trim()
    if (!name) throw new Error("the title must not be empty")
    if (name.includes("\n")) throw new Error("the title must be a single line")
    change.title = name
  }
  if (input.body !== undefined) change.description = input.body
  if (Object.keys(change).length === 0) throw new Error("pass a title, a body or both")
  await api.rest("PUT", mrPath(ref), change)
  return ref.url
}

export async function closeMr(ref: PrRef, comment: string | undefined, api: ForgeApi) {
  if (comment?.trim()) await api.rest("POST", `${mrPath(ref)}/notes`, { body: comment })
  await api.rest("PUT", mrPath(ref), { state_event: "close" })
  return ref.url
}
