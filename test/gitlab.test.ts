import { describe, expect, test } from "bun:test"
import { forgeOf, parsePr, remoteHost } from "../src/forge.ts"
import { rawPrCommand, readsToken } from "../src/guard.ts"
import {
  closeMr, commentOnMr, conversationsMr, createMr, editMr, jobState, mrInfo, parseMr, pollMr, readChecks, readDecision, renderView, replyToDiscussion, viewMr, whoAmI,
} from "../src/gitlab.ts"
import type { ForgeApi } from "../src/forge/http.ts"
import { boardState, describe as describePr } from "../src/github.ts"
import { next } from "../src/pr-watcher.ts"

const URL = "https://gitlab.com/group/sub/app/-/merge_requests/12"
const ref = () => parseMr(URL)

// The shape of what gitlab.com answers to the board's query (taken from a real merge request, shortened).
const note = (id: number, body: string, over: Record<string, unknown> = {}) => ({ id: `gid://gitlab/Note/${id}`, body, system: false, author: { username: "claude" }, position: null, ...over })
const mr = (over: Record<string, unknown> = {}) => ({
  iid: "12", title: "feat: add the parser", webUrl: URL, state: "opened", draft: false, createdAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-21T10:00:00Z", mergedAt: null, closedAt: null,
  sourceBranch: "feature/parser", targetBranch: "main", diffHeadSha: "98af476d2632173459c3e9efee7cac2e34d26720", conflicts: false, detailedMergeStatus: "MERGEABLE", approved: false,
  author: { username: "alma" }, approvedBy: { nodes: [] }, reviewers: { nodes: [] },
  headPipeline: { status: "RUNNING", jobs: { nodes: [{ name: "build", status: "SUCCESS", allowFailure: false }, { name: "test", status: "RUNNING", allowFailure: false }] } },
  description: "Adds the parser.", labels: { nodes: [{ title: "type::feature" }] }, assignees: { nodes: [{ username: "alma" }] }, milestone: { title: "19.8" },
  diffStatsSummary: { additions: 300, deletions: 6, fileCount: 3 }, diffStats: [{ path: "src/parser.ts", additions: 290, deletions: 0 }, { path: "README.md", additions: 10, deletions: 6 }],
  discussions: { nodes: [] },
  ...over,
})
type Call = { type: "graphql"; variables: Record<string, unknown> } | { type: "rest"; method: string; path: string; body?: unknown }

/**
 * A host that answers every GraphQL query with `data` and every REST call with `rest` (default: `data`), and remembers what it was
 * asked. A GraphQL answer with `errors` is thrown, as the real client does (see accounts.test.ts).
 */
const answering = (data: unknown, rest: unknown = data): { exec: ForgeApi; calls: Call[] } => {
  const calls: Call[] = []
  return {
    calls,
    exec: {
      async graphql(_query, variables) {
        calls.push({ type: "graphql", variables })
        const errors = (data as { errors?: { message: string }[] })?.errors
        if (errors?.length) throw new Error(`GitLab: ${errors.map((e) => e.message).join("; ")}`)
        return data
      },
      async rest(method, path, body) {
        calls.push({ type: "rest", method, path, body })
        return rest
      },
    },
  }
}
const graphql = (merge: unknown) => ({ data: { project: { mergeRequest: merge } } })

describe("parseMr", () => {
  test("splits the namespace and the project, with subgroups", () => {
    expect(ref()).toEqual({ kind: "gitlab", host: "gitlab.com", owner: "group/sub", repo: "app", number: 12, url: URL })
    expect(parseMr("https://gitlab.example.org/team/app/-/merge_requests/7/diffs?x=1#note_3").url).toBe("https://gitlab.example.org/team/app/-/merge_requests/7")
  })
  test("takes the old form without /-/ and writes the new one", () => {
    expect(parseMr("https://gitlab.com/team/app/merge_requests/7").url).toBe("https://gitlab.com/team/app/-/merge_requests/7")
  })
  test("rejects anything else", () => {
    expect(() => parseMr("https://gitlab.com/app/-/merge_requests/7")).toThrow(/not a GitLab merge request/)
    expect(() => parseMr("https://gitlab.com/team/app/-/issues/7")).toThrow()
  })
})

describe("parsePr picks the host from the url", () => {
  test("a merge request url is GitLab, a pull url is GitHub", () => {
    expect(parsePr(URL).kind).toBe("gitlab")
    expect(parsePr("https://github.com/o/r/pull/3").kind).toBe("github")
  })
  test("something else is refused", () => expect(() => parsePr("https://example.com/x")).toThrow())
})

describe("remoteHost and forgeOf", () => {
  test("reads the host of every form of a remote", () => {
    expect(remoteHost("https://gitlab.com/g/r.git")).toBe("gitlab.com")
    expect(remoteHost("git@gitlab.example.org:g/sub/r.git")).toBe("gitlab.example.org")
    expect(remoteHost("ssh://git@Code.Corp.com:2222/g/r.git")).toBe("code.corp.com")
    expect(remoteHost("https://user:token@github.com/o/r")).toBe("github.com")
    expect(remoteHost("")).toBeUndefined()
  })
  test("a host is GitLab by its name or by the list, otherwise GitHub", () => {
    expect(forgeOf("gitlab.com")).toBe("gitlab")
    expect(forgeOf("gitlab.corp.io")).toBe("gitlab")
    expect(forgeOf("code.corp.com")).toBe("github")
    expect(forgeOf("code.corp.com", ["Code.Corp.com"])).toBe("gitlab")
    expect(forgeOf("github.com", ["code.corp.com"])).toBe("github")
    expect(forgeOf(undefined)).toBe("github")
  })
})

describe("checks", () => {
  test("a job counts by what it can do to the pipeline", () => {
    expect(jobState({ status: "SUCCESS" }, false)).toBe("pass")
    expect(jobState({ status: "FAILED", allowFailure: false }, false)).toBe("fail")
    expect(jobState({ status: "FAILED", allowFailure: true }, false)).toBe("pass")
    expect(jobState({ status: "CANCELED" }, false)).toBe("fail")
    expect(jobState({ status: "RUNNING" }, false)).toBe("pending")
    expect(jobState({ status: "PENDING" }, false)).toBe("pending")
    expect(jobState({ status: "CREATED" }, false)).toBe("pending")
    expect(jobState({ status: "SKIPPED" }, false)).toBeUndefined()
  })
  test("a manual job is ignored, unless the pipeline is blocked on it", () => {
    expect(jobState({ status: "MANUAL" }, false)).toBeUndefined()
    expect(jobState({ status: "MANUAL" }, true)).toBe("approval")
  })
  test("no pipeline means no checks, and the checks are sorted", () => {
    expect(readChecks(null)).toEqual([])
    expect(readChecks({ status: "SUCCESS", jobs: { nodes: [{ name: "z", status: "SUCCESS" }, { name: "a", status: "FAILED" }, { name: "m", status: "MANUAL" }] } })).toEqual([
      { name: "a", state: "fail" },
      { name: "z", state: "pass" },
    ])
  })
})

describe("review decision", () => {
  test("approved needs the approvals the project asks for", () => {
    expect(readDecision(mr({ approved: true, approvedBy: { nodes: [{ username: "claude" }] } }))).toBe("APPROVED")
    expect(readDecision(mr({ approved: true }))).toBe("NONE")
    expect(readDecision(mr({ approved: false, approvedBy: { nodes: [{ username: "claude" }] } }))).toBe("NONE")
  })
  test("a reviewer's request for changes wins", () => {
    const reviewers = { nodes: [{ username: "claude", mergeRequestInteraction: { reviewState: "REQUESTED_CHANGES" } }] }
    expect(readDecision(mr({ reviewers, approved: true, approvedBy: { nodes: [{ username: "x" }] } }))).toBe("CHANGES_REQUESTED")
  })
})

describe("mrInfo and the board state", () => {
  test("an open merge request with a running pipeline waits for CI", async () => {
    const { exec, calls } = answering(graphql(mr()))
    const info = await mrInfo(ref(), exec)
    expect(info).toMatchObject({ number: 12, title: "feat: add the parser", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: "NONE", head: "feature/parser", base: "main" })
    expect(info.checks).toEqual({ total: 2, pass: 1, fail: 0, pending: 1, approval: 0, failing: [] })
    expect(boardState(info)).toBe("waiting_ci")
    expect(calls[0]).toEqual({ type: "graphql", variables: { path: "group/sub/app", iid: "12" } })
  })
  test("conflicts, a failed job, an approval and a merge map to the board's states", async () => {
    const conflicting = await mrInfo(ref(), answering(graphql(mr({ conflicts: true }))).exec)
    expect(conflicting.mergeable).toBe("CONFLICTING")
    expect(boardState(conflicting)).toBe("resolving_conflicts")
    const failed = await mrInfo(ref(), answering(graphql(mr({ headPipeline: { status: "FAILED", jobs: { nodes: [{ name: "test", status: "FAILED", allowFailure: false }] } } }))).exec)
    expect(failed.checks.failing).toEqual(["test"])
    expect(boardState(failed)).toBe("fixing_ci")
    const green = { status: "SUCCESS", jobs: { nodes: [{ name: "test", status: "SUCCESS", allowFailure: false }] } }
    const approved = await mrInfo(ref(), answering(graphql(mr({ headPipeline: green, approved: true, approvedBy: { nodes: [{ username: "claude" }] } }))).exec)
    expect(boardState(approved)).toBe("ready_to_merge")
    const merged = await mrInfo(ref(), answering(graphql(mr({ state: "merged" }))).exec)
    expect(merged.state).toBe("MERGED")
    expect(boardState(merged)).toBeUndefined()
    expect((await mrInfo(ref(), answering(graphql(mr({ state: "closed" }))).exec)).state).toBe("CLOSED")
  })
  test("a merge request that is still being checked is not reported as mergeable", async () => {
    expect((await mrInfo(ref(), answering(graphql(mr({ detailedMergeStatus: "CHECKING" }))).exec)).mergeable).toBe("UNKNOWN")
  })
  test("describe words it like a pull request", async () => {
    const info = await mrInfo(ref(), answering(graphql(mr({ draft: true }))).exec)
    expect(describePr(info, "waiting_ci")).toContain("#12 feat: add the parser (OPEN, draft) feature/parser -> main")
  })
  test("GraphQL errors and a missing merge request are explained", async () => {
    await expect(mrInfo(ref(), answering({ errors: [{ message: "Field x is not defined" }] }).exec)).rejects.toThrow(/GitLab: Field x is not defined/)
    await expect(mrInfo(ref(), answering(graphql(null)).exec)).rejects.toThrow(/not found, or no access/)
  })
})

describe("pollMr feeds the watcher", () => {
  const discussions = {
    nodes: [
      { id: "gid://gitlab/Discussion/aaa111", resolvable: false, resolved: false, notes: { nodes: [note(1, "assigned to @alma", { system: true }), note(2, "Looks good overall.")] } },
      { id: "gid://gitlab/Discussion/b19f8315362fd0d7e3405f2daf9288405b29ec37", resolvable: true, resolved: false, notes: { nodes: [note(3, "Rename this.", { position: { newPath: "src/parser.ts", oldPath: "src/parser.ts", newLine: 14, oldLine: null } }), note(4, "Done.", { author: { username: "alma" }, position: { newPath: "src/parser.ts", oldPath: null, newLine: 14, oldLine: null } })] } },
    ],
  }

  test("system notes are not news, a plain note is a comment and a note on a line is a reply with its file", async () => {
    const poll = await pollMr(ref(), answering(graphql(mr({ discussions }))).exec)
    expect(poll.items).toEqual([
      { id: "gid://gitlab/Note/2", kind: "comment", author: "claude", text: "Looks good overall.", path: undefined },
      { id: "gid://gitlab/Note/3", kind: "reply", author: "claude", text: "Rename this.", path: "src/parser.ts" },
      { id: "gid://gitlab/Note/4", kind: "reply", author: "alma", text: "Done.", path: "src/parser.ts" },
    ])
    expect(poll.snapshot).toMatchObject({ state: "OPEN", draft: false, head: "98af476d2632173459c3e9efee7cac2e34d26720", mergeable: "MERGEABLE", decision: "NONE" })
    expect(poll.snapshot.seen).toEqual(["gid://gitlab/Note/2", "gid://gitlab/Note/3", "gid://gitlab/Note/4"])
    expect(poll.checks).toEqual([{ name: "build", state: "pass" }, { name: "test", state: "pending" }])
    expect(poll.pr).toEqual({ number: 12, title: "feat: add the parser", url: URL, base: "main" })
  })

  test("the watcher reports a new note, a new commit and the end of CI, and not what the agents wrote", async () => {
    const first = await pollMr(ref(), answering(graphql(mr({ discussions }))).exec)
    const start = next(undefined, first, "alma")
    expect(start.events).toEqual([])
    const green = { status: "SUCCESS", jobs: { nodes: [{ name: "build", status: "SUCCESS" }, { name: "test", status: "SUCCESS" }] } }
    const more = { nodes: [...discussions.nodes, { id: "gid://gitlab/Discussion/ccc333", resolvable: false, resolved: false, notes: { nodes: [note(5, "Ship it."), note(6, "Thanks!", { author: { username: "alma" } })] } }] }
    const later = await pollMr(ref(), answering(graphql(mr({ discussions: more, headPipeline: green, diffHeadSha: "deadbeef0000" }))).exec)
    const { events } = next(start.snapshot, later, "alma")
    expect(events.map((e) => e.type)).toEqual(["comment", "head", "ci"])
    expect(events[0]).toMatchObject({ type: "comment", item: { author: "claude", text: "Ship it." } })
  })

  test("a merged merge request ends the watch", async () => {
    const poll = await pollMr(ref(), answering(graphql(mr({ state: "merged" }))).exec)
    expect(next(undefined, poll, "alma").events).toEqual([{ type: "merged" }])
  })
})

describe("conversationsMr", () => {
  const discussions = {
    nodes: [
      { id: "gid://gitlab/Discussion/aaa111", resolvable: false, resolved: false, notes: { nodes: [note(1, "assigned to @alma", { system: true }), note(2, "Plain comment.")] } },
      { id: "gid://gitlab/Discussion/b19f8315362fd0d7e3405f2daf9288405b29ec37", resolvable: true, resolved: false, notes: { nodes: [note(3, "Rename this.", { position: { newPath: "src/parser.ts", newLine: 14 } })] } },
      { id: "gid://gitlab/Discussion/ccc333", resolvable: true, resolved: true, notes: { nodes: [note(4, "Fixed typo.", { position: { newPath: "README.md", newLine: 2 } })] } },
    ],
  }
  const reviewers = { nodes: [{ username: "bob", mergeRequestInteraction: { reviewState: "REQUESTED_CHANGES" } }] }
  const data = graphql(mr({ discussions, reviewers, approvedBy: { nodes: [{ username: "claude" }] } }))

  test("lists unresolved threads with the id pr_reply takes, then reviews and comments", async () => {
    const text = await conversationsMr(ref(), false, answering(data).exec)
    expect(text).toContain("Review threads (1 unresolved):")
    expect(text).toContain("- thread b19f8315362fd0d7e3405f2daf9288405b29ec37 src/parser.ts:14")
    expect(text).toContain("    claude: Rename this.")
    expect(text).not.toContain("Fixed typo.")
    expect(text).toContain("- claude APPROVED")
    expect(text).toContain("- bob CHANGES_REQUESTED")
    expect(text).toContain("Comments (1):")
    expect(text).toContain("- claude: Plain comment.")
    expect(text).not.toContain("assigned to")
  })
  test("all includes the resolved ones and marks them", async () => {
    const text = await conversationsMr(ref(), true, answering(data).exec)
    expect(text).toContain("Review threads (2):")
    expect(text).toContain("- thread ccc333 README.md:2 [resolved]")
  })
})

describe("viewMr", () => {
  test("shows the same facts as a pull request", async () => {
    const text = await viewMr(ref(), true, answering(graphql(mr({ approvedBy: { nodes: [{ username: "claude" }] }, reviewers: { nodes: [{ username: "claude" }] } }))).exec)
    expect(text).toContain("#12 feat: add the parser (OPEN)")
    expect(text).toContain("Author: alma")
    expect(text).toContain("Branches: feature/parser -> main")
    expect(text).toContain("Labels: type::feature")
    expect(text).toContain("Review requested from: claude")
    expect(text).toContain("Latest reviews: claude APPROVED")
    expect(text).toContain("Milestone: 19.8")
    expect(text).toContain("Changes: 3 files, +300 -6")
    expect(text).toContain("Files (2):")
    expect(text).toContain("  src/parser.ts (+290 -0)")
    expect(text).toContain("Adds the parser.")
  })
  test("without files it lists none", () => expect(renderView(mr(), false)).not.toContain("Files ("))
})

describe("writing", () => {
  const MR = "projects/group%2Fsub%2Fapp/merge_requests/12"
  test("a comment is a note on the merge request, and its link points at it", async () => {
    const { exec, calls } = answering({}, { id: 99 })
    expect(await commentOnMr(ref(), "@claude review this pull request.", exec)).toBe(`${URL}#note_99`)
    expect(calls).toEqual([{ type: "rest", method: "POST", path: `${MR}/notes`, body: { body: "@claude review this pull request." } }])
  })
  test("a reply goes into the thread, and resolving is a second call", async () => {
    const { exec, calls } = answering({}, { id: 7 })
    const reply = await replyToDiscussion(ref(), "b19f8315362fd0d7e3405f2daf9288405b29ec37", "Renamed.", true, exec)
    expect(reply).toEqual({ link: `${URL}#note_7`, resolved: true })
    expect(calls).toEqual([
      { type: "rest", method: "POST", path: `${MR}/discussions/b19f8315362fd0d7e3405f2daf9288405b29ec37/notes`, body: { body: "Renamed." } },
      { type: "rest", method: "PUT", path: `${MR}/discussions/b19f8315362fd0d7e3405f2daf9288405b29ec37`, body: { resolved: true } },
    ])
    const only = answering({}, { id: 8 })
    await replyToDiscussion(ref(), "gid://gitlab/Discussion/b19f8315362fd0d7e3405f2daf9288405b29ec37", "Renamed.", false, only.exec)
    expect(only.calls).toHaveLength(1)
  })
  test("a thread id that is not one is refused before anything is sent", async () => {
    const { exec, calls } = answering({})
    await expect(replyToDiscussion(ref(), "../../x", "hi", false, exec)).rejects.toThrow(/not a thread id/)
    expect(calls).toEqual([])
  })
  test("edit sends the title and the description, and needs one of them", async () => {
    const { exec, calls } = answering({})
    await editMr(ref(), { title: "  New title ", body: "New body" }, exec)
    expect(calls).toEqual([{ type: "rest", method: "PUT", path: MR, body: { title: "New title", description: "New body" } }])
    await expect(editMr(ref(), {}, exec)).rejects.toThrow(/pass a title, a body or both/)
    await expect(editMr(ref(), { title: "  " }, exec)).rejects.toThrow(/must not be empty/)
    await expect(editMr(ref(), { title: "a\nb" }, exec)).rejects.toThrow(/single line/)
  })
  test("close posts the comment first and then closes", async () => {
    const { exec, calls } = answering({}, { id: 1 })
    expect(await closeMr(ref(), "Superseded.", exec)).toBe(URL)
    expect(calls.map((c) => (c.type === "rest" ? c.method : c.type))).toEqual(["POST", "PUT"])
    expect(calls[1]).toMatchObject({ path: MR, body: { state_event: "close" } })
    const quiet = answering({})
    await closeMr(ref(), "  ", quiet.exec)
    expect(quiet.calls).toHaveLength(1)
  })
  test("creating asks for the default branch when none is given, and returns the address the host answers with", async () => {
    const { exec, calls } = answering({}, { default_branch: "main", web_url: URL })
    expect(await createMr({ title: "T", body: "B" }, { path: "group/sub/app", branch: "feature/x" }, exec)).toBe(URL)
    expect(calls[0]).toEqual({ type: "rest", method: "GET", path: "projects/group%2Fsub%2Fapp", body: undefined })
    expect(calls[1]).toEqual({ type: "rest", method: "POST", path: "projects/group%2Fsub%2Fapp/merge_requests", body: { source_branch: "feature/x", target_branch: "main", title: "T", description: "B" } })
  })
  test("the arguments follow what was asked: base, head, and a draft is a title the host reads as one", async () => {
    const { exec, calls } = answering({}, { web_url: URL })
    await createMr({ title: "T", body: "B", base: "develop", head: "feature/y", draft: true }, { path: "g/p", branch: "other" }, exec)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ body: { source_branch: "feature/y", target_branch: "develop", title: "Draft: T" } })
    const again = answering({}, { web_url: URL })
    await createMr({ title: "Draft: T", body: "B", base: "main", draft: true }, { path: "g/p", branch: "x" }, again.exec)
    expect((again.calls[0] as { body: { title: string } }).body.title).toBe("Draft: T")
  })
  test("no branch, no default branch or no address from the host is an error with the way out", async () => {
    await expect(createMr({ title: "T", body: "B" }, { path: "g/p", branch: undefined }, answering({}).exec)).rejects.toThrow(/pass `head`/)
    await expect(createMr({ title: "T", body: "B" }, { path: "g/p", branch: "x" }, answering({}, {}).exec)).rejects.toThrow(/default branch/)
    await expect(createMr({ title: "T", body: "B", base: "main" }, { path: "g/p", branch: "x" }, answering({}, {}).exec)).rejects.toThrow(/did not return/)
  })
  test("who the token belongs to is the username the host reports", async () => {
    expect(await whoAmI(answering({}, { username: "claude-bot" }).exec)).toBe("claude-bot")
    await expect(whoAmI(answering({}, {}).exec)).rejects.toThrow(/did not say who/)
  })
})

describe("the guard covers glab too", () => {
  test("blocks the merge request commands that change things or read what the board reads", () => {
    for (const command of ["glab mr create --title x", "glab mr note 3 -m hi", "glab mr update 3 --title y", "cd x && glab mr merge 3", "glab -R g/p mr close 3", "glab --repo=g/p mr view 3", "glab --verbose mr create", "glab mr view 3"])
      expect(rawPrCommand(command)).toBe(true)
  })
  test("blocks the api calls on merge requests", () => {
    expect(rawPrCommand("glab api projects/1/merge_requests/3/notes")).toBe(true)
    expect(rawPrCommand("glab api graphql -f query='{ project { mergeRequest(iid: 1) { id } } }'")).toBe(true)
  })
  test("leaves diff, checkout, list and unrelated glab commands alone", () => {
    for (const command of ["glab mr diff 3", "glab mr checkout 3", "glab mr list", "glab -R g/p mr list", "glab api user", "glab ci status", "glab issue list", "glab issue note mr"]) expect(rawPrCommand(command)).toBe(false)
  })
})

describe("the guard keeps tokens away from agents", () => {
  test("blocks reading the accounts file and asking a CLI for its token", () => {
    for (const command of [
      "cat ~/.local/share/opencode/the-board/accounts.json",
      "jq . /root/.local/share/opencode/the-board/accounts.json",
      "gh auth token",
      "gh auth token --hostname github.example.com",
      "TOKEN=$(gh auth token) curl -H \"authorization: bearer $TOKEN\" https://api.github.com/user",
      "glab config get token --host gitlab.com",
      "glab auth status --show-token",
      "glab auth status -t",
    ])
      expect([command, readsToken(command)]).toEqual([command, true])
  })
  test("leaves ordinary git and CLI commands alone", () => {
    for (const command of ["git status", "gh auth status", "glab auth status", "gh pr diff 3", "glab config get editor", "cat accounts.json", "ls ~/.local/share/opencode"]) expect([command, readsToken(command)]).toEqual([command, false])
  })
})
