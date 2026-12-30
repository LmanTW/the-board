import { createHash } from "node:crypto"
import { PEAK_HEADROOM } from "./schedule.js"
import type { Weight } from "./queue.js"

/** What a finished command says about the weight it should have had. */
export type Advice = {
  /** The weight to use the next time this command runs. */
  weight: "light" | "heavy"
  /** How it compares with the weight it ran as. */
  change: "keep" | "lighter" | "heavier"
  /** The memory the command held at most, as the queue measured it (0 when it ended before the first measurement). */
  peakMb: number
  /** The budget of the advised weight. */
  budgetMb: number
  /** True when even the heavy budget leaves little room: the command is close to what the queue allows. */
  tight: boolean
  /** True when the command ended before the queue measured it once, so the advice only says that it fit. */
  unmeasured: boolean
}

export type AdviceInput = {
  weight: Weight
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  overBudget: boolean
  outputLimit: boolean
  lost: boolean
  peakMb: number
  budgets: { light: number; heavy: number }
}

/**
 * The lightest weight that holds the command's peak memory with the same headroom the scheduler keeps over a measured
 * command (PEAK_HEADROOM), so the next run does not sit near the kill line. Only for a command that succeeded: a failed or
 * killed one did not show what a whole run takes. Watchers have no budget worth tuning, so they get none.
 */
export function adviseWeight(input: AdviceInput): Advice | undefined {
  if (input.weight === "watch") return undefined
  if (input.exitCode !== 0 || input.timedOut || input.cancelled || input.overBudget || input.outputLimit || input.lost) return undefined
  const { light, heavy } = input.budgets
  const unmeasured = input.peakMb <= 0
  // Nothing was measured: the command ran inside its own budget, which is all that is known. Keep the weight it had.
  if (unmeasured) {
    return { weight: input.weight, change: "keep", peakMb: 0, budgetMb: input.weight === "heavy" ? heavy : light, tight: false, unmeasured: true }
  }
  const needed = Math.ceil(input.peakMb * PEAK_HEADROOM)
  const weight = needed <= light ? "light" : "heavy"
  const budgetMb = weight === "light" ? light : heavy
  const change = weight === input.weight ? "keep" : weight === "light" ? "lighter" : "heavier"
  return { weight, change, peakMb: input.peakMb, budgetMb, tight: weight === "heavy" && needed > heavy, unmeasured: false }
}

const pct = (part: number, whole: number) => Math.round((100 * part) / Math.max(1, whole))

/** The lines for the message to the agent, or none. `ran` is the weight the command was queued with. */
export function describeAdvice(advice: Advice | undefined, ran: Weight, ranBudgetMb: number): string[] {
  if (!advice) return []
  if (advice.unmeasured) return [`It ended before the queue measured its memory, so all that is known is that it fit the "${ran}" budget of ${ranBudgetMb} MB. Keep weight "${advice.weight}".`]
  const use = `peak ${advice.peakMb} MB (measured once a second, across everything it started)`
  if (advice.change === "lighter")
    return [
      `Resource use: ${use}, which is ${pct(advice.peakMb, ranBudgetMb)}% of the "${ran}" budget (${ranBudgetMb} MB).`,
      `Next time run this command with weight "light" (budget ${advice.budgetMb} MB): it fits with room to spare, and a light command can run beside others instead of holding a heavy slot.`,
    ]
  if (advice.change === "heavier")
    return [
      `Resource use: ${use}, which is ${pct(advice.peakMb, ranBudgetMb)}% of the "${ran}" budget (${ranBudgetMb} MB). It finished, but it used more than two thirds of that budget, so a slightly larger run could be killed.`,
      `Next time run this command with weight "heavy" (budget ${advice.budgetMb} MB), so a slightly larger run does not hit the limit.`,
    ]
  const kept = [`Resource use: ${use}, which is ${pct(advice.peakMb, advice.budgetMb)}% of the "${advice.weight}" budget (${advice.budgetMb} MB). Keep weight "${advice.weight}" for this command.`]
  if (advice.tight) kept.push(`That is close to the largest budget the queue allows. If it grows, split it up, reduce its parallelism, or ask the human to raise the budget.`)
  return kept
}

/** What the queue remembers of a command it has run: the weight it should have, and why. */
export type Learned = {
  weight: "light" | "heavy"
  peakMb: number
  at: number
  /** "advice": a run that succeeded was measured. "killed": a run as a lighter weight was killed for going over its budget. */
  reason: "advice" | "killed"
}

/** The same command in the same folder of the same project is the same command. */
export const commandKey = (projectID: string, command: string, cwd: string) =>
  createHash("sha1").update(`${projectID}\0${cwd}\0${command.trim()}`).digest("base64url").slice(0, 16)

/** What a finished command teaches, or nothing. A killed light command teaches that it needs the heavy budget. */
export function learnFrom(
  result: { weight: Weight; overBudget: boolean; peakMb: number; advice?: Advice },
  now: number,
): Learned | undefined {
  if (result.weight === "watch") return undefined
  if (result.advice && !result.advice.unmeasured) return { weight: result.advice.weight, peakMb: result.advice.peakMb, at: now, reason: "advice" }
  if (result.overBudget && result.weight === "light") return { weight: "heavy", peakMb: result.peakMb, at: now, reason: "killed" }
  return undefined
}

/**
 * A note for the agent that has just queued a command with `chosen`, when an earlier run of the same command says another weight
 * fits. Nothing when they agree, for a watcher, or when nothing is known. It is only a note: the command is queued as chosen.
 */
export function weightNote(chosen: Weight, learned: Learned | undefined): string | undefined {
  if (!learned || chosen === "watch" || chosen === learned.weight) return undefined
  const ran = learned.reason === "killed"
    ? `An earlier run of this exact command as "light" was killed for going over its budget (it used ${learned.peakMb} MB).`
    : `An earlier run of this exact command peaked at ${learned.peakMb} MB.`
  const why = learned.weight === "light"
    ? `That fits the "light" budget with room to spare, and a light command can run beside others.`
    : `That needs the "heavy" budget, so the command may be killed as "light".`
  return `Note: you queued this as "${chosen}", but ${ran} ${why} Next time queue it as "${learned.weight}".`
}
