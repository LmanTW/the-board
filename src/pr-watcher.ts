import { gh, type PrRef } from "./github.js"

/**
 * One watcher per pull request on the board. Each poll asks GitHub once for everything that can change, compares the
 * answer with the last snapshot and turns every difference into an event. The events of one poll are one message.
 */

export type CheckState = "pass" | "fail" | "pending" | "approval"

export type Snapshot = {
  state: "OPEN" | "CLOSED" | "MERGED"
  draft: boolean
  head: string
  mergeable: string
  /** Review decision: GitHub's, or worked out from the latest review of each reviewer when the repository has none. */
  decision: string
  /** The id of every comment, review and thread reply that was seen. Ids only, so the stored snapshot stays small. */
  seen: string[]
  /** What CI looked like when it was last reported for this head, "" if not yet. */
  ci: string
}

export type Item = { id: string; kind: "comment" | "review" | "reply"; author: string; text: string; state?: string; path?: string }

export type Check = { name: string; state: CheckState }

export type Poll = {
  snapshot: Omit<Snapshot, "ci">
  items: Item[]
  checks: Check[]
  pr: { number: number; title: string; url: string; base: string }
}

const QUERY = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$number){
  number title url state isDraft mergeable reviewDecision headRefOid baseRefName
  comments(last:100){ nodes{ id author{login} body } }
  reviews(last:100){ nodes{ id author{login} state body } }
  reviewThreads(first:100){ nodes{ path comments(last:100){ nodes{ id author{login} body } } } }
  commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100){ nodes{ __typename ... on CheckRun{ name status conclusion } ... on StatusContext{ context state } } } } } } }
} } }`

const FAILED = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ERROR"]

type Raw = Record<string, any>

export function checkState(item: Raw): CheckState {
  const result = item.conclusion || item.state || ""
  if (item.status === "WAITING" || result === "ACTION_REQUIRED") return "approval"
  if (FAILED.includes(result)) return "fail"
  if ((item.status && item.status !== "COMPLETED") || result === "PENDING" || result === "EXPECTED") return "pending"
  return "pass"
}

export const clip = (body: string) => {
  const text = (body ?? "").trim()
  return text.length > 1200 ? `${text.slice(0, 1200)}… (cut)` : text
}

/** GitHub's review decision, or the one the latest reviews add up to when the repository does not compute it. */
export function decide(reviewDecision: string | null, reviews: { author: string; state: string }[]) {
  if (reviewDecision) return reviewDecision
  const latest = new Map<string, string>()
  for (const r of reviews) if (!["COMMENTED", "PENDING", "DISMISSED"].includes(r.state)) latest.set(r.author, r.state)
  const states = [...latest.values()]
  return states.includes("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : states.includes("APPROVED") ? "APPROVED" : "NONE"
}

/** Turns the GraphQL answer into a poll. Pure, so it can be tested. */
export function readPoll(data: Raw): Poll {
  const pr = data.data.repository.pullRequest as Raw
  const who = (a: Raw | null) => a?.login ?? "unknown"
  const reviews = (pr.reviews.nodes as Raw[]).filter((r) => r.state !== "PENDING")
  const items: Item[] = [
    ...(pr.comments.nodes as Raw[]).map((c): Item => ({ id: c.id, kind: "comment", author: who(c.author), text: clip(c.body) })),
    ...reviews.map((r): Item => ({ id: r.id, kind: "review", author: who(r.author), text: clip(r.body), state: r.state })),
    ...(pr.reviewThreads.nodes as Raw[]).flatMap((t) => (t.comments.nodes as Raw[]).map((c): Item => ({ id: c.id, kind: "reply", author: who(c.author), text: clip(c.body), path: t.path }))),
  ]
  const contexts: Raw[] = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []
  const checks = contexts.map((c): Check => ({ name: String(c.name ?? c.context ?? "unnamed check"), state: checkState(c) })).toSorted((a, b) => a.name.localeCompare(b.name))
  return {
    snapshot: {
      state: pr.state,
      draft: Boolean(pr.isDraft),
      head: pr.headRefOid,
      mergeable: pr.mergeable ?? "UNKNOWN",
      decision: decide(pr.reviewDecision, reviews.map((r) => ({ author: who(r.author), state: r.state }))),
      seen: items.map((i) => i.id),
    },
    items,
    checks,
    pr: { number: pr.number, title: pr.title, url: pr.url, base: pr.baseRefName },
  }
}

export async function pollPr(ref: PrRef): Promise<Poll> {
  const raw = await gh(["api", "graphql", "--hostname", ref.host, "-f", `query=${QUERY}`, "-f", `owner=${ref.owner}`, "-f", `name=${ref.repo}`, "-F", `number=${ref.number}`])
  return readPoll(JSON.parse(raw))
}

export type Event =
  | { type: "comment" | "review" | "reply"; item: Item }
  | { type: "decision"; from: string; to: string }
  | { type: "ci"; failed: string[]; passed: number; total: number; approval: number }
  | { type: "conflict"; conflicting: boolean }
  | { type: "head"; head: string }
  | { type: "ready" }
  | { type: "closed" }
  | { type: "merged" }

/** CI counts as reported-worthy once nothing is pending. The key says how it ended, so the same ending is reported once. */
export function ciKey(checks: Check[]) {
  if (checks.length === 0 || checks.some((c) => c.state === "pending")) return ""
  const failed = checks.filter((c) => c.state === "fail").map((c) => c.name)
  if (failed.length) return `fail:${failed.join(",")}`
  const approval = checks.filter((c) => c.state === "approval").length
  return approval ? `approval:${approval}` : "pass"
}

/**
 * What changed since the last snapshot, and the snapshot to keep. `me` is the account the agents write with (the gh
 * login): what it wrote is not news. The first poll of a PR has no `previous` and reports nothing but its end.
 */
export function next(previous: Snapshot | undefined, poll: Poll, me: string): { events: Event[]; snapshot: Snapshot } {
  const now = poll.snapshot
  const key = ciKey(poll.checks)
  const headChanged = previous !== undefined && now.head !== previous.head
  // A new commit starts CI over, so the last report no longer counts.
  const reported = previous && !headChanged ? previous.ci : ""
  const snapshot: Snapshot = { ...now, ci: key || reported }
  if (now.state === "MERGED") return { events: [{ type: "merged" }], snapshot }
  if (now.state === "CLOSED") return { events: [{ type: "closed" }], snapshot }
  if (!previous) return { events: [], snapshot: { ...now, ci: key } }

  const events: Event[] = []
  const seen = new Set(previous.seen)
  for (const item of poll.items) {
    if (seen.has(item.id) || item.author === me) continue
    if (item.kind === "review" && !item.text && item.state === "COMMENTED") continue
    events.push({ type: item.kind, item })
  }
  if (now.decision !== previous.decision) events.push({ type: "decision", from: previous.decision, to: now.decision })
  const conflicting = now.mergeable === "CONFLICTING"
  if (conflicting !== (previous.mergeable === "CONFLICTING")) events.push({ type: "conflict", conflicting })
  if (headChanged) events.push({ type: "head", head: now.head })
  if (previous.draft && !now.draft) events.push({ type: "ready" })
  if (key && key !== reported)
    events.push({
      type: "ci",
      failed: poll.checks.filter((c) => c.state === "fail").map((c) => c.name),
      passed: poll.checks.filter((c) => c.state === "pass").length,
      total: poll.checks.length,
      approval: poll.checks.filter((c) => c.state === "approval").length,
    })
  return { events, snapshot }
}

const quote = (text: string) => (text ? text.split("\n").map((l) => `> ${l}`).join("\n") : "")

/** The words for the agent: a heading, then one section per event with what to do next. Empty when there is nothing. */
export function describeEvents(pr: Poll["pr"], events: Event[]): string {
  const label = `PR #${pr.number}`
  if (events.some((e) => e.type === "merged"))
    return `# ${label} merged\n\n${label} "${pr.title}" was merged. It is no longer watched and is off the board.`
  if (events.some((e) => e.type === "closed"))
    return `# ${label} closed\n\n${label} "${pr.title}" was closed without being merged. It is no longer watched and is off the board.`
  if (events.length === 0) return ""

  const sections = events.map((e): string => {
    switch (e.type) {
      case "comment":
        return `## New comment by ${e.item.author}\n\n${quote(e.item.text)}`
      case "review":
        return `## ${e.item.author} reviewed: ${e.item.state}${e.item.text ? `\n\n${quote(e.item.text)}` : ""}`
      case "reply":
        return `## New reply by ${e.item.author} on ${e.item.path ?? "a review thread"}\n\n${quote(e.item.text)}`
      case "decision":
        return e.to === "APPROVED"
          ? "## Review status: approved\n\nWhen CI is green and there are no conflicts, wait for the human to merge."
          : e.to === "CHANGES_REQUESTED"
            ? "## Review status: changes requested\n\nRead the comments with pr_conversations, answer with pr_reply, push the fixes, then ask for a review again with pr_comment."
            : `## Review status changed: ${e.from} → ${e.to}`
      case "ci":
        return e.failed.length
          ? `## CI failed\n\n${e.failed.length} of ${e.total} checks failed: ${e.failed.join(", ")}. Fix it and push.`
          : e.approval
            ? `## CI is waiting for approval\n\n${e.approval} run${e.approval === 1 ? "" : "s"} will not start until someone approves ${e.approval === 1 ? "it" : "them"}. Ask the human with board_ask.`
            : `## CI passed\n\nAll ${e.total} checks passed.`
      case "conflict":
        return e.conflicting
          ? `## Merge conflict\n\nThe PR conflicts with ${pr.base}. Resolve it and push; CI may not run until then.`
          : "## Merge conflict resolved\n\nThe PR merges cleanly again."
      case "head":
        return `## New commit\n\nThe branch now points at ${e.head.slice(0, 9)}.`
      case "ready":
        return "## Marked ready for review"
      default:
        return ""
    }
  })
  return [`# ${label}: ${events.length === 1 ? "one change" : `${events.length} changes`}`, `"${pr.title}"`, ...sections.filter(Boolean)].join("\n\n")
}
