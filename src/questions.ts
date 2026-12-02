import { globalState, JsonStore } from "./json-store.js"

export type Option = { label: string; description?: string; recommended?: boolean }
export type Message = { role: "user" | "assistant"; text: string; at: number }

export type Question = {
  id: string
  sessionID: string
  agent: string | null
  branch: string | null
  question: string
  context: string
  options: Option[]
  status: "pending" | "answered" | "dismissed" | "lost"
  answer: string | null
  askedAt: number
  answeredAt: number | null
  thinking: boolean
  delivered: boolean
  thread: Message[]
}

export type Outcome = { status: "answered"; answer: string } | { status: "dismissed" }

const KEEP = 100

const thinkingSet = () => globalState("question-thinking", () => new Set<string>())

export function wakeText(question: Question) {
  const asked = `Your board_ask question "${question.question}"`
  if (question.status === "answered")
    return `# Question Answered\n\n${asked} was answered by the human.\n\n## Answer\n\n${question.answer}\n\nContinue from here; do not ask again.`
  return `# Question Dismissed\n\n${asked} was dismissed by the human without an answer. Decide yourself or ask differently.`
}

export class QuestionStore extends JsonStore<Question[]> {
  private items: Question[] = []

  private async refresh() {
    const stored = (await this.readRaw()) ?? []
    const thinking = thinkingSet()
    this.items = stored.map((q) => ({ ...q, thinking: thinking.has(q.id), delivered: q.delivered ?? true }))
  }

  list(): Promise<Question[]> {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.toSorted((a, b) => b.askedAt - a.askedAt)
    })
  }

  get(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.find((q) => q.id === id)
    })
  }

  undelivered() {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.filter((q) => (q.status === "answered" || q.status === "dismissed") && !q.delivered)
    })
  }

  markDelivered(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question || question.delivered) return
      question.delivered = true
      await this.save()
    })
  }

  /** Stores a question and returns it at once. The answer reaches the agent as a message (see `index.ts`), not as a result of this call. */
  async ask(input: Pick<Question, "sessionID" | "agent" | "branch" | "question" | "context" | "options">): Promise<Question> {
    const question: Question = {
      ...input,
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      status: "pending",
      answer: null,
      askedAt: Date.now(),
      answeredAt: null,
      thinking: false,
      delivered: false,
      thread: [],
    }
    await this.exclusive(async () => {
      await this.refresh()
      this.items.push(question)
      this.items = this.items.slice(-KEEP)
      await this.save()
    })
    return question
  }

  close(id: string, outcome: Outcome) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question || question.status !== "pending") return undefined
      question.status = outcome.status
      question.answer = outcome.status === "answered" ? outcome.answer : null
      question.answeredAt = Date.now()
      question.thinking = false
      question.delivered = false
      thinkingSet().delete(id)
      await this.save()
      return { question }
    })
  }

  addMessage(id: string, message: Message) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question) return undefined
      question.thread.push(message)
      await this.save()
      return question
    })
  }

  async setThinking(id: string, thinking: boolean) {
    if (thinking) thinkingSet().add(id)
    else thinkingSet().delete(id)
  }

  clear() {
    return this.exclusive(async () => {
      await this.refresh()
      const count = this.items.length
      this.items = []
      await this.save()
      return count
    })
  }

  private save() {
    return this.persist(this.items)
  }
}
