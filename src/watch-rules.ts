import type { PrInfo } from "./github.js"
import type { StateID } from "./states.js"

export function watchMessage(
  watch: string,
  info: PrInfo,
  state: StateID | undefined,
  minutes: number,
  ended: "timeout" | "lost" | undefined,
) {
  const pr = `PR #${info.number}`
  const next = (line: string) => `Next: ${line}`
  const lines = (title: string, ...body: string[]) => [`# ${title}`, ...body].join("\n\n")
  if (info.state === "MERGED") return lines(`${pr} merged`, `${pr} "${info.title}" was merged${watch === "merge" ? "" : ` while you were watching ${watch}`}. Nothing more to watch, and it is off the board.`)
  if (info.state === "CLOSED") return lines(`${pr} closed`, `${pr} "${info.title}" was closed without being merged${watch === "merge" ? "" : ` while you were watching ${watch}`}. Nothing more to watch, and it is off the board.`)
  if (ended)
    return lines(`${pr} ${watch} watch ${ended === "timeout" ? "timed out" : "lost"}`, `The ${watch} watch of ${pr} ${ended === "timeout" ? `ran for ${minutes} minutes without finishing` : "stopped unexpectedly"}. The PR is still open (${state ?? "unknown state"}).`, next(`start a new watch with pr_watch if you still need it.`))
  if (info.checks.approval > 0) return lines(`${pr} needs a CI approval`, `A CI run of ${pr} is waiting for someone to approve it, so it will not start by itself.`, next("ask the human to approve the run with board_ask, then watch again."))
  if (info.mergeable === "CONFLICTING") return lines(`${pr} has conflicts`, `${pr} has merge conflicts with ${info.base}.`, next("resolve them, push, check with pr_status, then watch again."))
  if (info.review === "CHANGES_REQUESTED") return lines(`${pr} needs changes`, `A reviewer requested changes on ${pr}.`, next("read them with pr_conversations, answer with pr_reply, push, then watch again."))
  if (watch === "ci") {
    if (info.checks.fail > 0) return lines(`${pr} CI failed`, `CI failed on ${pr}: ${info.checks.failing.join(", ")}.`, next("fix it, push, then watch ci again."))
    if (info.checks.total === 0) return lines(`${pr} has no CI`, `No checks were reported for ${pr}.`, next(info.review === "APPROVED" ? 'watch "merge".' : 'watch "review".'))
    return lines(`${pr} CI passed`, `All ${info.checks.total} checks passed on ${pr}.`, next(info.review === "APPROVED" ? 'it is approved: watch "merge".' : 'watch "review" for feedback.'))
  }
  if (watch === "review") {
    if (info.review === "APPROVED") return lines(`${pr} approved`, `${pr} was approved.`, next(info.checks.pending > 0 ? 'CI is still running: watch "ci", then "merge".' : 'watch "merge".'))
    return lines(`${pr} has new feedback`, `Someone reviewed or commented on ${pr}.`, next("read it with pr_conversations and answer with pr_reply."))
  }
  return lines(`${pr} changed`, `The merge watch of ${pr} ended, but the PR is still open (${state ?? "unknown state"}).`, next("check it with pr_status."))
}

export type WatchKindName = "ci" | "review" | "merge"

export function watchRefusal(info: PrInfo, watch: WatchKindName, boardState: StateID | undefined): string | undefined {
  if (info.state !== "OPEN" || watch === "review") return undefined
  const pr = `PR #${info.number}`
  if (info.checks.approval > 0)
    return `A CI run of ${pr} is waiting for someone to approve it, so a ${watch} watch would never finish. Ask the human to approve the run with board_ask, then call pr_watch again.`
  if (watch === "merge" && info.mergeable !== "CONFLICTING") {
    if (info.checks.pending > 0 || (info.checks.total === 0 && boardState === "waiting_ci"))
      return `CI of ${pr} has not finished yet. Watch "ci" first, and watch "merge" once CI has passed.`
    if (info.checks.fail > 0)
      return `CI of ${pr} failed (${info.checks.failing.join(", ")}), so it cannot be merged. Fix it and push, then watch "ci" again.`
    if (info.review === "REVIEW_REQUIRED")
      return `${pr} still needs an approving review before it can be merged. Watch "review" first, and watch "merge" once it is approved.`
    if (info.review === "CHANGES_REQUESTED")
      return `A reviewer requested changes on ${pr}. Address them with pr_conversations and pr_reply, push, then watch "review" or "ci".`
  }
  if (info.mergeable === "CONFLICTING")
    return `${pr} has merge conflicts with ${info.base}, so a ${watch} watch would never finish (CI may not even run). Resolve the conflicts, push, check with pr_status, then call pr_watch again.`
  return undefined
}
