import { describe, expect, test } from "bun:test"
import { decide, describeEvents, next, readPoll, ciKey, type Check, type Item, type Poll, type Snapshot } from "../src/pr-watcher.js"
import { PrWatchers, SnapshotStore } from "../src/pr-watchers.js"
import type { Entry } from "../src/store.js"

const ME = "agent"
const pr = { number: 7, title: "Add the parser", url: "https://github.com/o/r/pull/7", base: "main" }

const poll = (over: Partial<Poll["snapshot"]> = {}, items: Item[] = [], checks: Check[] = []): Poll => ({
  snapshot: { state: "OPEN", draft: false, head: "aaaaaaaaaaaa", mergeable: "MERGEABLE", decision: "NONE", seen: items.map((i) => i.id), ...over },
  items,
  checks,
  pr,
})

const comment = (id: string, author = "claude", text = "Looks fine"): Item => ({ id, kind: "comment", author, text })
const review = (id: string, state: string, text = "", author = "claude"): Item => ({ id, kind: "review", author, text, state })
const reply = (id: string, author = "claude"): Item => ({ id, kind: "reply", author, text: "Please rename this", path: "src/a.ts" })
const checks = (...states: [string, Check["state"]][]): Check[] => states.map(([name, state]) => ({ name, state }))

/** The snapshot a first poll stores, so later polls have something to compare with. */
const first = (p: Poll) => next(undefined, p, ME).snapshot
const types = (events: { type: string }[]) => events.map((e) => e.type)

describe("what the watcher reports", () => {
  test("the first poll of a PR reports nothing, whatever is already on it", () => {
    const p = poll({ decision: "APPROVED" }, [comment("c1"), review("r1", "APPROVED")], checks(["build", "fail"]))
    expect(next(undefined, p, ME).events).toEqual([])
  })

  test("a new comment, review and thread reply from someone else", () => {
    const before = first(poll())
    const now = poll({}, [comment("c1"), review("r1", "COMMENTED", "Two nits"), reply("t1")])
    expect(types(next(before, now, ME).events)).toEqual(["comment", "review", "reply"])
  })

  test("what the agents' own account wrote is not news, and neither is an old comment", () => {
    const before = first(poll({}, [comment("old")]))
    const now = poll({}, [comment("old"), comment("mine", ME), reply("mine2", ME)])
    expect(next(before, now, ME).events).toEqual([])
  })

  test("an empty COMMENTED review is the shell of an inline review and is skipped", () => {
    const before = first(poll())
    expect(next(before, poll({}, [review("r1", "COMMENTED", "")]), ME).events).toEqual([])
    expect(types(next(before, poll({}, [review("r2", "APPROVED", "")]), ME).events)).toEqual(["review"])
  })

  test("the review status changing", () => {
    const before = first(poll({ decision: "NONE" }))
    const approved = next(before, poll({ decision: "APPROVED" }), ME).events
    expect(approved).toEqual([{ type: "decision", from: "NONE", to: "APPROVED" }])
    const changes = next(first(poll({ decision: "APPROVED" })), poll({ decision: "CHANGES_REQUESTED" }), ME).events
    expect(changes).toEqual([{ type: "decision", from: "APPROVED", to: "CHANGES_REQUESTED" }])
    expect(next(approved ? first(poll({ decision: "APPROVED" })) : before, poll({ decision: "APPROVED" }), ME).events).toEqual([])
  })

  test("a conflict appearing, and going away", () => {
    const clean = first(poll())
    expect(next(clean, poll({ mergeable: "CONFLICTING" }), ME).events).toEqual([{ type: "conflict", conflicting: true }])
    const conflicted = first(poll({ mergeable: "CONFLICTING" }))
    expect(next(conflicted, poll({ mergeable: "MERGEABLE" }), ME).events).toEqual([{ type: "conflict", conflicting: false }])
    // UNKNOWN is GitHub still computing: not a change
    expect(next(clean, poll({ mergeable: "UNKNOWN" }), ME).events).toEqual([])
  })

  test("merged and closed end the watch, whatever else changed", () => {
    const before = first(poll())
    expect(next(before, poll({ state: "MERGED" }, [comment("c1")]), ME).events).toEqual([{ type: "merged" }])
    expect(next(before, poll({ state: "CLOSED" }), ME).events).toEqual([{ type: "closed" }])
  })

  test("a new commit, and marking a draft ready", () => {
    const before = first(poll({ draft: true }))
    expect(types(next(before, poll({ draft: false, head: "bbbbbbbbbbbb" }), ME).events)).toEqual(["head", "ready"])
  })
})

describe("what the watcher says about CI", () => {
  test("nothing is said while checks run, and one line when they settle: passed", () => {
    const before = first(poll({}, [], checks(["a", "pending"], ["b", "pass"])))
    const running = next(before, poll({}, [], checks(["a", "pending"], ["b", "pass"])), ME)
    expect(running.events).toEqual([])
    const done = next(running.snapshot, poll({}, [], checks(["a", "pass"], ["b", "pass"])), ME)
    expect(done.events).toEqual([{ type: "ci", failed: [], passed: 2, total: 2, approval: 0 }])
  })

  test("a failure is named, and reported once, not at every poll", () => {
    const before = first(poll({}, [], checks(["build", "pending"], ["lint", "pass"])))
    const failed = next(before, poll({}, [], checks(["build", "fail"], ["lint", "pass"])), ME)
    expect(failed.events).toEqual([{ type: "ci", failed: ["build"], passed: 1, total: 2, approval: 0 }])
    expect(next(failed.snapshot, poll({}, [], checks(["build", "fail"], ["lint", "pass"])), ME).events).toEqual([])
  })

  test("a failure that turns into a pass is reported as a pass", () => {
    const failed = first(poll({}, [], checks(["build", "fail"])))
    expect(next(failed, poll({}, [], checks(["build", "pass"])), ME).events).toEqual([{ type: "ci", failed: [], passed: 1, total: 1, approval: 0 }])
  })

  test("a new commit starts CI over, so its result is reported again even when it ends the same way", () => {
    const green = first(poll({}, [], checks(["build", "pass"])))
    const pushed = next(green, poll({ head: "bbbbbbbbbbbb" }, [], checks(["build", "pending"])), ME)
    expect(types(pushed.events)).toEqual(["head"])
    const done = next(pushed.snapshot, poll({ head: "bbbbbbbbbbbb" }, [], checks(["build", "pass"])), ME)
    expect(types(done.events)).toEqual(["ci"])
  })

  test("a run that waits for approval is reported once", () => {
    const before = first(poll({}, [], checks(["build", "pending"])))
    const waiting = next(before, poll({}, [], checks(["build", "approval"])), ME)
    expect(waiting.events).toEqual([{ type: "ci", failed: [], passed: 0, total: 1, approval: 1 }])
    expect(next(waiting.snapshot, poll({}, [], checks(["build", "approval"])), ME).events).toEqual([])
  })

  test("a PR with no checks says nothing about CI", () => {
    const before = first(poll())
    expect(next(before, poll(), ME).events).toEqual([])
    expect(ciKey([])).toBe("")
  })
})

describe("the message", () => {
  test("one heading, one section per change, with what to do next", () => {
    const events = next(first(poll()), poll({ decision: "CHANGES_REQUESTED" }, [comment("c1", "claude", "Rename `a`\nand `b`")], checks(["build", "fail"])), ME).events
    const text = describeEvents(pr, events)
    expect(text).toStartWith("# PR #7: 3 changes")
    expect(text).toContain("## New comment by claude\n\n> Rename `a`\n> and `b`")
    expect(text).toContain("## Review status: changes requested")
    expect(text).toContain("pr_conversations")
    expect(text).toContain("## CI failed")
    expect(text).toContain("build")
  })

  test("merged and closed are short and say the PR is no longer watched", () => {
    expect(describeEvents(pr, [{ type: "merged" }])).toContain("# PR #7 merged")
    expect(describeEvents(pr, [{ type: "merged" }])).toContain("no longer watched")
    expect(describeEvents(pr, [{ type: "closed" }])).toContain("without being merged")
  })

  test("no events, no message", () => expect(describeEvents(pr, [])).toBe(""))
})

describe("reading GitHub's answer", () => {
  const answer = {
    data: {
      repository: {
        pullRequest: {
          number: 7, title: "Add the parser", url: pr.url, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, headRefOid: "abc123def456", baseRefName: "main",
          comments: { nodes: [{ id: "c1", author: { login: "claude" }, body: "hi" }] },
          reviews: { nodes: [{ id: "r1", author: { login: "claude" }, state: "APPROVED", body: "" }, { id: "r2", author: { login: "me" }, state: "PENDING", body: "draft" }] },
          reviewThreads: { nodes: [{ path: "a.ts", comments: { nodes: [{ id: "t1", author: null, body: "x" }] } }] },
          commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" }, { __typename: "StatusContext", context: "ci/x", state: "PENDING" }] } } } }] },
        },
      },
    },
  }

  test("items, checks and the decision", () => {
    const read = readPoll(answer)
    expect(read.items.map((i) => i.id)).toEqual(["c1", "r1", "t1"])
    expect(read.items.at(-1)?.author).toBe("unknown")
    expect(read.checks).toEqual([{ name: "build", state: "fail" }, { name: "ci/x", state: "pending" }])
    expect(read.snapshot.decision).toBe("APPROVED")
    expect(read.snapshot.seen).toEqual(["c1", "r1", "t1"])
  })

  test("a repository without a computed decision is worked out from the latest review of each reviewer", () => {
    expect(decide(null, [])).toBe("NONE")
    expect(decide(null, [{ author: "a", state: "APPROVED" }])).toBe("APPROVED")
    expect(decide(null, [{ author: "a", state: "CHANGES_REQUESTED" }, { author: "a", state: "APPROVED" }])).toBe("APPROVED")
    expect(decide(null, [{ author: "a", state: "APPROVED" }, { author: "b", state: "CHANGES_REQUESTED" }])).toBe("CHANGES_REQUESTED")
    expect(decide("REVIEW_REQUIRED", [{ author: "a", state: "APPROVED" }])).toBe("REVIEW_REQUIRED")
  })
})

describe("the watcher over time", () => {
  const entry = (n: number, session: string | null = "ses_a"): Entry => ({ url: `https://github.com/o/r/pull/${n}`, pr: n, task: "t", title: `PR ${n}`, state: "waiting_review", note: "", sessionID: session, updatedAt: 0 })
  const memory = () => {
    const data = new Map<string, unknown>()
    return { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value) }
  }

  const setup = (entries: Entry[]) => {
    const delivered: { id: string; sessionID: string; text: string }[] = []
    const synced: string[] = []
    const polls = new Map<string, Poll[]>()
    const calls: string[] = []
    let clock = 0
    const snapshots = new SnapshotStore(memory(), "snap")
    const watchers = new PrWatchers({
      entries: async () => entries,
      snapshots,
      deliver: (item) => void delivered.push(item),
      sync: async (url) => (synced.push(url), undefined),
      notify: () => {},
      poll: async (url) => {
        calls.push(url)
        const queue = polls.get(url)
        if (!queue || queue.length === 0) throw new Error("no answer")
        return queue.length > 1 ? queue.shift()! : queue[0]
      },
      me: async () => ME,
      now: () => clock,
    })
    return { watchers, delivered, synced, polls, calls, snapshots, advance: (ms: number) => (clock += ms), entries }
  }
  const url = (n: number) => `https://github.com/o/r/pull/${n}`

  test("it watches a PR from the first poll to its merge and reports each change once, in one message per poll", async () => {
    const t = setup([entry(7)])
    t.polls.set(url(7), [poll(), poll({}, [comment("c1")]), poll({}, [comment("c1")]), poll({ decision: "APPROVED" }, [comment("c1")], checks(["build", "pass"])), poll({ state: "MERGED" })])
    await t.watchers.tick()
    expect(t.delivered).toEqual([])
    t.advance(60_000)
    await t.watchers.tick()
    expect(t.delivered.map((d) => d.text.split("\n")[0])).toEqual(["# PR #7: one change"])
    t.advance(60_000)
    await t.watchers.tick()
    expect(t.delivered).toHaveLength(1)
    t.advance(60_000)
    await t.watchers.tick()
    expect(t.delivered[1].text).toContain("# PR #7: 2 changes")
    t.advance(60_000)
    await t.watchers.tick()
    expect(t.delivered[2].text).toContain("# PR #7 merged")
    expect(t.delivered.every((d) => d.sessionID === "ses_a")).toBe(true)
    expect(Object.keys(await t.snapshots.all())).toEqual([])
    expect(t.synced).toContain(url(7))
  })

  test("a PR that leaves the board is forgotten, and a PR with no session is not watched", async () => {
    const t = setup([entry(1), entry(2, null)])
    t.polls.set(url(1), [poll()])
    t.polls.set(url(2), [poll()])
    await t.watchers.tick()
    expect(t.calls).toEqual([url(1)])
    expect(Object.keys(await t.snapshots.all())).toEqual([url(1)])
    t.entries.length = 0
    await t.watchers.tick()
    expect(Object.keys(await t.snapshots.all())).toEqual([])
  })

  test("a failing poll is retried later with a growing pause and does not stop the others", async () => {
    const t = setup([entry(1), entry(2)])
    t.polls.set(url(2), [poll()])
    await t.watchers.tick()
    expect(t.calls).toEqual([url(1), url(2)])
    t.calls.length = 0
    t.advance(10_000)
    await t.watchers.tick()
    expect(t.calls).toEqual([])
    t.advance(120_000)
    await t.watchers.tick()
    expect(t.calls).toContain(url(1))
  })

  test("a quiet PR is polled less often, and hurry() brings it back to the fast pace", async () => {
    const t = setup([entry(1)])
    t.polls.set(url(1), [poll()])
    await t.watchers.tick()
    for (let i = 0; i < 20; i++) (t.advance(60_000), await t.watchers.tick())
    t.calls.length = 0
    t.advance(31_000)
    await t.watchers.tick()
    expect(t.calls).toEqual([])
    t.watchers.hurry(url(1))
    await t.watchers.tick()
    expect(t.calls).toEqual([url(1)])
  })

  test("the stored snapshot survives a restart: a comment made while the plugin was down is reported", async () => {
    const storage = memory()
    const run = async (p: Poll) => {
      const delivered: string[] = []
      const watchers = new PrWatchers({ entries: async () => [entry(7)], snapshots: new SnapshotStore(storage, "snap"), deliver: (i) => void delivered.push(i.text), sync: async () => undefined, notify: () => {}, poll: async () => p, me: async () => ME, now: () => 0 })
      await watchers.tick()
      return delivered
    }
    expect(await run(poll())).toEqual([])
    const after = await run(poll({}, [comment("c1", "claude", "While you were away")]))
    expect(after).toHaveLength(1)
    expect(after[0]).toContain("While you were away")
  })
})
