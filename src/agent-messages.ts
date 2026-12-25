export const MAX_MESSAGE_CHARS = 4000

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
