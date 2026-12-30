import { describeAdvice } from "./advice.js"
import type { JobResult } from "./queue.js"

export function fence(content: string, lang = "") {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length))
  const ticks = "`".repeat(longest + 1)
  return `${ticks}${lang}\n${content}\n${ticks}`
}

function describeResult(r: JobResult) {
  const status = r.overBudget
    ? "KILLED (over memory budget)"
    : r.timedOut
    ? "TIMED OUT"
    : r.cancelled
      ? "CANCELLED"
      : r.outputLimit
        ? "KILLED (output limit)"
        : r.lost
          ? "LOST (the process vanished, for example after a host reboot)"
          : r.exitCode === 0
            ? "OK"
            : `FAILED (exit ${r.exitCode})`
  const tier = r.overBudget
    ? [
        r.hardLimitMb
          ? `WRONG TIER: this command allocated memory faster than the queue could poll and hit the hard limit of ${r.hardLimitMb} MB (budget ${r.budgetMb} MB for "${r.weight}"), so the kernel killed it with everything it started.`
          : `WRONG TIER: this command used ${r.peakMb} MB, over the "${r.weight}" budget of ${r.budgetMb} MB, so the queue killed it.`,
        r.weight === "heavy"
          ? "Do not run it again as is. Split it up, reduce its parallelism (for example cargo -j2), or ask the human to raise the budget."
          : `It is not a ${r.weight} command. Run it again with a heavier weight.`,
      ]
    : []
  const advice = describeAdvice(r.advice, r.weight, r.budgetMb)
  const stats = `${status} after ${Math.round(r.ranMs / 1000)}s (queued ${Math.round(r.waitedMs / 1000)}s, peak ${r.peakMb} MB)${r.restored ? ", survived a server restart" : ""}`
  return { tier, stats, advice }
}

export function formatWake(
  job: { id: string; description: string; command: string },
  r: JobResult,
) {
  const { tier, stats, advice } = describeResult(r)
  return [
    "# Queued Command Result",
    `Your run_queued command "${job.description}" (${job.id}) has finished.`,
    fence(job.command, "sh"),
    "## Status",
    ...tier.map((line) => `> ${line}`),
    stats,
    ...(advice.length ? ["## Weight For Next Time", ...advice] : []),
    `Full log: \`${r.logFile}\``,
    "## Command Output",
    fence(r.tail),
    "Continue from here; do not run the command again.",
  ].join("\n\n")
}
