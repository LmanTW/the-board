import { gh, login, parsePr } from "./github.js"
import { quote } from "./queue.js"

export type WatchKind = "ci" | "review" | "merge"

const decisionJq = [
  '([.reviews[]? | select(.state != "COMMENTED" and .state != "PENDING" and .state != "DISMISSED")] | group_by(.author.login) | map(last)) as $latest',
  '| (if (.reviewDecision // "") != "" then .reviewDecision elif any($latest[]; .state == "CHANGES_REQUESTED") then "CHANGES_REQUESTED" else "NONE" end) as $decision',
].join("\n")

const reviewJq = (me: string) =>
  `${decisionJq}\n| "\\(.state) \\($decision) \\([.reviews[]?, .comments[]?] | map(select((.author.login // "") != ${JSON.stringify(me)})) | length)"`

export async function reviewBaseline(url: string) {
  const me = await login()
  const out = await gh(["pr", "view", parsePr(url).url, "--json", "state,reviewDecision,reviews,comments", "--jq", reviewJq(me)])
  const [, decision, activity] = out.split(" ")
  return { me, decision: decision || "NONE", activity: Number(activity) || 0 }
}

const ciJq = [
  '(.statusCheckRollup // []) as $c',
  '| def bad: (.conclusion // .state // "") as $x | (["FAILURE","TIMED_OUT","CANCELLED","STARTUP_FAILURE","ERROR"] | index($x)) != null;',
  'def approval: ((.status // "") == "WAITING") or ((.conclusion // "") == "ACTION_REQUIRED");',
  'def open: ((.status // "COMPLETED") != "COMPLETED") or (((.state // "") == "PENDING") or ((.state // "") == "EXPECTED"));',
  'if .state != "OPEN" then "closed"',
  'elif ($c | length) == 0 then "none"',
  'elif any($c[]; approval) then "approval"',
  'elif any($c[]; bad) then "fail"',
  'elif any($c[]; open) then "pending"',
  'else "pass" end',
].join("\n")

export function watchScript(
  kind: WatchKind,
  url: string,
  baseline?: { me: string; decision: string; activity: number },
): string {
  const target = quote(parsePr(url).url)
  if (kind === "ci") {
    const deadline = Math.floor(Date.now() / 1000) + 300
    return [
      `r=$(gh pr view ${target} --json state,statusCheckRollup --jq ${quote(ciJq)}) || exit 2`,
      'echo "ci: $r"',
      'case "$r" in',
      "  pending) exit 1 ;;",
      `  none) [ "$(date +%s)" -lt ${deadline} ] && exit 1; exit 0 ;;`,
      "  *) exit 0 ;;",
      "esac",
    ].join("\n")
  }
  if (kind === "review") {
    if (!baseline) throw new Error("review watcher needs a baseline")
    return [
      `r=$(gh pr view ${target} --json state,reviewDecision,reviews,comments --jq ${quote(reviewJq(baseline.me))}) || exit 2`,
      "set -- $r",
      `echo "review: state=$1 decision=$2 activity=$3 (at start: decision=${baseline.decision}, activity=${baseline.activity})"`,
      '[ "$1" != OPEN ] && exit 0',
      `[ "$2" != ${quote(baseline.decision)} ] && exit 0`,
      `[ "$3" -gt ${baseline.activity} ] && exit 0`,
      "exit 1",
    ].join("\n")
  }
  return [
    `r=$(gh pr view ${target} --json state,mergeable --jq '"\\(.state) \\(.mergeable)"') || exit 2`,
    'echo "merge: $r"',
    'case "$r" in',
    '  "OPEN MERGEABLE"|"OPEN UNKNOWN") exit 1 ;;',
    "  *) exit 0 ;;",
    "esac",
  ].join("\n")
}
