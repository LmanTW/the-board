export const MAX_MESSAGE_CHARS = 4000

/** A model as OpenCode names it: the provider, the model and, for some, a variant (a reasoning effort). */
export type ModelRef = { id: string; providerID: string; variant?: string }

/**
 * The model a dispatched agent starts on: the dispatcher's own, so a task is not quietly handed to whatever the default is.
 * Undefined when the dispatcher's session does not say, and then OpenCode picks as it does for any new session.
 */
export function inheritModel(model: Partial<ModelRef> | null | undefined): ModelRef | undefined {
  if (!model || typeof model.id !== "string" || typeof model.providerID !== "string" || !model.id || !model.providerID) return undefined
  return { id: model.id, providerID: model.providerID, ...(model.variant ? { variant: model.variant } : {}) }
}

/** The session of the agent with this name (ignoring case), or undefined. */
export function findAgent(names: Record<string, string>, name: string) {
  const wanted = name.trim().toLowerCase()
  if (!wanted) return undefined
  return Object.entries(names).find(([, agent]) => agent.toLowerCase() === wanted)?.[0]
}

/** What the recipient reads. It says who wrote and how to answer, because the recipient has no other context. */
export function formatMessage(from: string, message: string) {
  return [
    `# Message from ${from}`,
    `Another agent on this project, ${from}, sent you this message. It is not from the human.`,
    message.trim(),
    `To answer, call agent_send with \`to: "${from}"\`. Answer only if ${from} needs something from you: a message that needs no answer needs none.`,
  ].join("\n\n")
}

/** The first prompt of an agent another agent started. It has no other context, so it says who started it, what for, and how to report. */
export function formatDispatch(from: string, name: string, task: string) {
  return [
    `# You were started by ${from}`,
    `You are ${name}, a new agent on this project. ${from}, another agent, started you (not the human) to do the task below.`,
    "## Task",
    task.trim(),
    [
      "## How to work",
      "- Add a task for this work to the roadmap with task_update before you start, and keep its status current.",
      `- When you are done, or blocked, tell ${from} with agent_send (to: "${from}"): what you did, where, and what is left. ${from} is waiting for that message.`,
      "- Ask the human with board_ask only for a decision that is theirs.",
      "- Do not start other agents with agent_dispatch unless the task above says to.",
    ].join("\n"),
  ].join("\n\n")
}

/**
 * Stops two agents from answering each other without end: one sender may send a few messages to one recipient per
 * window, and the next is refused until the window has passed.
 */
export class MessageLimiter {
  private sent = new Map<string, number[]>()

  constructor(
    private limit = 5,
    private windowMs = 10 * 60 * 1000,
  ) {}

  /** Records a message and returns 0, or returns how many seconds to wait and records nothing. */
  take(from: string, to: string, now = Date.now()) {
    const key = `${from}>${to}`
    const recent = (this.sent.get(key) ?? []).filter((at) => now - at < this.windowMs)
    if (recent.length >= this.limit) {
      this.sent.set(key, recent)
      return Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000))
    }
    this.sent.set(key, [...recent, now])
    return 0
  }
}
