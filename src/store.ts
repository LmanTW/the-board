import { JsonStore, type Storage } from "./json-store.js"
import { STATE_IDS, type StateID } from "./states.js"

export type Entry = {
  url: string
  pr: number | null
  task: string
  title: string
  state: StateID
  note: string
  sessionID: string | null
  updatedAt: number
  /** The name of the agent whose session owns it. Filled in when the board is read, never stored. */
  agent?: string | null
}

export type Board = { entries: Entry[] }

export type { Storage }

const prNumber = (url: string) => {
  const match = url.match(/\/(?:pull|pulls|merge_requests)\/(\d+)/)
  return match ? Number(match[1]) : null
}

const normalize = (url: string) => {
  const clean = url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "")
  if (!/^https?:\/\//.test(clean)) throw new Error(`not a PR url: ${url}`)
  return clean
}

export class BoardStore extends JsonStore<Board> {
  private board: Board = { entries: [] }

  private async refresh() {
    const stored = await this.readRaw()
    this.board = {
      entries: (stored?.entries ?? [])
        .filter((e) => typeof e.url === "string" && typeof e.task === "string" && STATE_IDS.includes(e.state))
        .map((e) => ({ ...e, note: e.note ?? "", sessionID: e.sessionID ?? null })),
    }
  }

  list() {
    return this.exclusive(async () => {
      await this.refresh()
      return this.board.entries.toSorted((a, b) => b.updatedAt - a.updatedAt)
    })
  }

  update(input: { url: string; task: string; title: string; state: StateID; note?: string }, sessionID: string | null) {
    return this.exclusive(() => this.apply(input, sessionID))
  }

  private async apply(input: { url: string; task: string; title: string; state: StateID; note?: string }, sessionID: string | null) {
    await this.refresh()
    if (!STATE_IDS.includes(input.state)) throw new Error(`unknown state ${input.state}`)
    const title = input.title.trim()
    if (!title) throw new Error("title is required")
    const url = normalize(input.url)
    let entry = this.board.entries.find((e) => e.url === url)
    const created = !entry
    if (!entry) {
      entry = { url, pr: prNumber(url), task: input.task, title, state: input.state, note: "", sessionID, updatedAt: Date.now() }
      this.board.entries.push(entry)
    }
    const changed = created || entry.title !== title || entry.task !== input.task || entry.state !== input.state
    entry.title = title
    entry.task = input.task
    entry.state = input.state
    if (input.note !== undefined) entry.note = input.note.trim()
    if (!entry.sessionID) entry.sessionID = sessionID
    if (changed) entry.updatedAt = Date.now()
    await this.save()
    return { entry, created, changed }
  }

  remove(url: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const key = normalize(url)
      const entry = this.board.entries.find((e) => e.url === key)
      if (!entry) return undefined
      this.board.entries = this.board.entries.filter((e) => e !== entry)
      await this.save()
      return entry
    })
  }

  clear() {
    return this.exclusive(async () => {
      await this.refresh()
      const count = this.board.entries.length
      this.board = { entries: [] }
      await this.save()
      return count
    })
  }

  private save() {
    return this.persist(this.board)
  }
}
