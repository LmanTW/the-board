import { boardState, parsePr, prInfo, type PrInfo } from "../github.js"
import { loopScript } from "../queue.js"
import { reviewBaseline, watchScript, type WatchKind } from "../watch.js"
import { watchRefusal } from "../watch-rules.js"
import type { Services } from "./context.js"
import type { SyncPr } from "./sync.js"

export const WATCH_ACTIVE_SEC = 3600

export type StartWatch = ReturnType<typeof createStartWatch>

export type WatchStart =
  | { status: "started"; id: string; replaced: number; number: number }
  | { status: "closed"; number: number; state: string }
  | { status: "refused"; number: number; message: string }

export function createStartWatch({ ctx, queue, projectID, sessionInfo }: Pick<Services, "ctx" | "queue" | "projectID" | "sessionInfo">, syncPr: SyncPr) {
  return async (
    url: string,
    watch: WatchKind,
    sessionID: string,
    opts: { intervalSec?: number; pauseAfterSec?: number } = {},
  ): Promise<WatchStart> => {
    const ref = parsePr(url)
    const current = await prInfo(ref.url)
    if (current.state !== "OPEN") {
      await syncPr(ref.url, sessionID, { optional: true }).catch(() => undefined)
      return { status: "closed", number: ref.number, state: current.state }
    }
    const refusal = watchRefusal(current, watch, boardState(current))
    if (refusal) {
      await syncPr(ref.url, sessionID, { optional: true }).catch(() => undefined)
      return { status: "refused", number: ref.number, message: refusal }
    }
    const baseline = watch === "review" ? await reviewBaseline(ref.url) : undefined
    const script = loopScript(watchScript(watch, ref.url, baseline), Math.max(10, opts.intervalSec ?? 30))
    const replaced = queue.stopTagged(projectID, (tag) => tag.kind === "pr-watch" && tag.url === ref.url && tag.watch === watch)
    const session = await sessionInfo(sessionID)
    const id = queue.runInBackground({
      tag: { kind: "pr-watch", url: ref.url, watch },
      command: `watch ${watch} of ${ref.url}`,
      wrapped: script,
      description: `Watch ${watch} of PR ${ref.number}`,
      weight: "watch",
      cwd: session?.directory ?? ctx.location.directory,
      sessionID,
      projectID,
      timeoutSec: queue.options.maxTimeoutSec,
      pauseAfterSec: opts.pauseAfterSec ?? WATCH_ACTIVE_SEC,
    })
    return { status: "started", id, replaced, number: ref.number }
  }
}

/**
 * A comment that mentions @claude is a request for a review, and Claude ignores it unless the comment STARTS with
 * "@claude review". Returns what is wrong with the comment, or undefined when it is fine or is no request at all.
 */
export function reviewRequestProblem(body: string): string | undefined {
  if (!/(^|[^\w@/])@claude(?![\w-])/i.test(body)) return undefined
  if (/^\s*@claude review\b/.test(body)) return undefined
  return [
    'A comment that mentions @claude is a request for a review, and Claude ignores it unless the comment STARTS with "@claude review".',
    "Nothing was posted. Put the request first and the rest after it, for example:",
    "",
    '  @claude review head <sha>',
    "",
    "  <your status text>",
    "",
    "Call pr_comment again. If you only meant to refer to Claude and not ask for a review, write \"Claude\" without the @.",
  ].join("\n")
}

// Claude only reacts to a comment that starts with "@claude review", so a request has to begin with exactly that.
export const REVIEW_REQUEST = "@claude review this pull request."

// Which watcher a PR needs next, from what GitHub says now. The review cycle comes first; CI and
// the merge follow once it is approved. Undefined means someone has to act first (conflicts, a
// failed or unapproved CI run).
export function nextWatch(info: PrInfo): WatchKind | undefined {
  if (info.state !== "OPEN") return undefined
  if (info.review !== "APPROVED") return "review"
  if (info.mergeable === "CONFLICTING" || info.checks.approval > 0 || info.checks.fail > 0) return undefined
  return info.checks.pending > 0 ? "ci" : "merge"
}
