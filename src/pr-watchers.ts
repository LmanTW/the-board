import { JsonStore, type Storage } from "./json-store.js"
import { login, parsePr, pollPr, type Context as ForgeContext } from "./forge.js"
import type { PrRef } from "./github.js"
import { describeEvents, next, type Poll, type Snapshot } from "./pr-watcher.js"
import type { Entry } from "./store.js"
import type { StateID } from "./states.js"

type SnapshotMap = Record<string, Snapshot>

export class SnapshotStore extends JsonStore<SnapshotMap> {
  constructor(storage: Storage, key: string) {
    super(storage, key)
  }

  all() {
    return this.exclusive(async () => ({ ...((await this.readRaw()) ?? {}) }))
  }

  save(map: SnapshotMap) {
    return this.exclusive(() => this.persist(map))
  }
}

type SyncResult = { auto?: string }

export type WatcherDeps = {
  /** The accounts the PRs are read with. */
  forge: ForgeContext
  entries: () => Promise<Entry[]>
  snapshots: SnapshotStore
  /** Puts the message on its way to the session. The queue merges it with anything else waiting for that session. */
  deliver: (item: { id: string; sessionID: string; text: string }) => void
  /** Refreshes the board row of a PR, and removes it when it is merged or closed. */
  sync: (url: string, sessionID: string) => Promise<SyncResult | undefined>
  /** Called when the board changed, so the UI refreshes. */
  notify: () => void
  poll?: (url: string) => Promise<Poll>
  /** The account the agents write with on the host of this PR. */
  me?: (ref: PrRef) => Promise<string>
  intervalMs?: number
  now?: () => number
}

/**
 * One watcher for every pull request on the board. A PR is watched from the moment it is on the board until it is
 * merged or closed, and everything that happens to it is reported to the session that owns it.
 */
export class PrWatchers {
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false
  private failures = new Map<string, { count: number; next: number }>()
  /** When each PR is looked at next, and when something last happened to it: a quiet PR is polled less often. */
  private due = new Map<string, number>()
  private active = new Map<string, number>()
  private me = new Map<string, string>()
  private stopped = false

  constructor(private deps: WatcherDeps) {}

  start() {
    const interval = this.deps.intervalMs ?? 30_000
    this.timer = setInterval(() => void this.tick(), interval)
    this.timer.unref?.()
    setTimeout(() => void this.tick(), 2_000).unref?.()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** A PR that was just opened or pushed to is looked at soon, at the fast pace. */
  hurry(url: string) {
    this.due.delete(url)
    this.active.set(url, (this.deps.now ?? Date.now)())
  }

  /** Looks at every PR now instead of waiting for the next interval, for example right after one was opened. */
  kick() {
    return this.tick()
  }

  async tick() {
    if (this.running || this.stopped) return
    this.running = true
    try {
      const entries = (await this.deps.entries()).filter((e) => e.sessionID)
      const known = await this.deps.snapshots.all()
      const urls = new Set(entries.map((e) => parsePr(e.url).url))
      let changed = false
      for (const url of Object.keys(known)) if (!urls.has(url)) (delete known[url], (changed = true))
      for (const entry of entries) {
        if (this.stopped) break
        const url = parsePr(entry.url).url
        if (await this.watch(entry, url, known)) changed = true
      }
      if (changed) await this.deps.snapshots.save(known)
    } finally {
      this.running = false
    }
  }

  /**
   * How long until a PR is looked at again. GitHub allows 5000 queries an hour for the whole account and a poll costs
   * one, so a PR that has been quiet for a while is polled less often: 30s for 5 minutes after something happened,
   * 1 minute until 30 minutes, then 2 minutes.
   */
  private interval(url: string, now: number) {
    const base = this.deps.intervalMs ?? 30_000
    const quiet = now - (this.active.get(url) ?? now)
    return quiet < 5 * 60_000 ? base : quiet < 30 * 60_000 ? base * 2 : base * 4
  }

  /** Polls one PR. Returns true when the stored snapshots changed. */
  private async watch(entry: Entry, url: string, known: SnapshotMap) {
    const now = (this.deps.now ?? Date.now)()
    const failed = this.failures.get(url)
    if (failed && failed.next > now) return false
    if ((this.due.get(url) ?? 0) > now) return false
    let poll: Poll
    try {
      poll = await (this.deps.poll ?? ((u) => pollPr(this.deps.forge, parsePr(u))))(url)
    } catch {
      const count = (failed?.count ?? 0) + 1
      this.failures.set(url, { count, next: now + Math.min(5 * 60_000, 30_000 * 2 ** Math.min(count, 4)) })
      return false
    }
    this.failures.delete(url)
    this.due.set(url, now + this.interval(url, now))
    const ref = parsePr(url)
    const account = `${ref.kind}:${ref.host}`
    if (!this.me.has(account)) this.me.set(account, await (this.deps.me ?? ((r) => login(this.deps.forge, r)))(ref).catch(() => ""))

    const result = next(known[url], poll, this.me.get(account) ?? "")
    const ended = poll.snapshot.state !== "OPEN"
    if (ended) {
      const synced = await this.deps.sync(url, entry.sessionID!).catch(() => undefined)
      const text = describeEvents(poll.pr, result.events)
      this.deps.deliver({ id: `pr:${url}:end`, sessionID: entry.sessionID!, text: synced?.auto ? `${text}\n\n${synced.auto}` : text })
      delete known[url]
      this.deps.notify()
      return true
    }
    if (result.events.length > 0 || !known[url]) this.active.set(url, now)
    const before = JSON.stringify(known[url])
    known[url] = result.snapshot
    const stored = JSON.stringify(result.snapshot) !== before
    if (result.events.length === 0) return stored
    this.deps.deliver({ id: `pr:${url}:${now}`, sessionID: entry.sessionID!, text: describeEvents(poll.pr, result.events) })
    // The board row follows what GitHub says (waiting for CI, fixing CI, ...).
    await this.deps.sync(url, entry.sessionID!).catch(() => undefined)
    this.deps.notify()
    return true
  }
}

export type { StateID }
