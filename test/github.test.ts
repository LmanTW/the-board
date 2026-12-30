import { describe, expect, test } from "bun:test"
import type { ForgeApi } from "../src/forge/http.ts"
import { boardState, closePr, commentOnPr, conversations, createPr, editPr, parsePr, prInfo, remotePath, renderView, replyToThread, viewPr, whoAmI } from "../src/github.ts"

const URL = "https://github.com/acme/app/pull/12"
const ref = () => parsePr(URL)

type Call = { type: "graphql"; query: string; variables: Record<string, unknown> } | { type: "rest"; method: string; path: string; body?: unknown }

/** A host that answers every GraphQL query with `data` and every REST call with `rest`, and remembers what it was asked. */
const answering = (data: unknown, rest: unknown = {}): { api: ForgeApi; calls: Call[] } => {
  const calls: Call[] = []
  return {
    calls,
    api: {
      async graphql(query, variables) {
        calls.push({ type: "graphql", query, variables })
        return data
      },
      async rest(method, path, body) {
        calls.push({ type: "rest", method, path, body })
        return rest
      },
    },
  }
}
const pull = (over: Record<string, unknown> = {}) => ({
  number: 12, title: "feat: add the parser", url: URL, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewDecision: null, headRefName: "feature/parser", baseRefName: "main",
  createdAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-21T10:00:00Z", mergedAt: null, closedAt: null, body: "Adds the parser.", author: { login: "alma" },
  additions: 300, deletions: 6, changedFiles: 3, milestone: { title: "19.8" },
  labels: { nodes: [{ name: "type: feature" }] }, assignees: { nodes: [{ login: "alma" }] },
  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "claude" } }, { requestedReviewer: { __typename: "Team", name: "core" } }] },
  latestReviews: { nodes: [{ author: { login: "claude" }, state: "APPROVED" }] },
  reviews: { nodes: [] },
  files: { nodes: [{ path: "src/parser.ts", additions: 290, deletions: 0 }, { path: "README.md", additions: 10, deletions: 6 }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: null }] } } } }] },
  ...over,
})
const graphql = (p: unknown) => ({ data: { repository: { pullRequest: p } } })

describe("parsePr", () => {
  test("takes the host, the owner, the repository and the number, and writes the url back clean", () => {
    expect(ref()).toEqual({ kind: "github", host: "github.com", owner: "acme", repo: "app", number: 12, url: URL })
    expect(parsePr("https://git.corp.com/o/r/pull/7/files?x=1#diff").url).toBe("https://git.corp.com/o/r/pull/7")
    expect(() => parsePr("https://github.com/o/r/issues/7")).toThrow(/not a GitHub pull request/)
  })
})

describe("prInfo and the board state", () => {
  test("an open pull request with a build running waits for CI", async () => {
    const { api, calls } = answering(graphql(pull()))
    const info = await prInfo(ref(), api)
    expect(info).toMatchObject({ number: 12, title: "feat: add the parser", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: "NONE", head: "feature/parser", base: "main" })
    expect(info.checks).toEqual({ total: 2, pass: 1, fail: 0, pending: 1, approval: 0, failing: [] })
    expect(boardState(info)).toBe("waiting_ci")
    expect(calls[0]).toMatchObject({ type: "graphql", variables: { owner: "acme", name: "app", number: 12 } })
  })
  test("conflicts, a failed check, a run waiting for approval and the review decision map to the board's states", async () => {
    const read = async (over: Record<string, unknown>) => prInfo(ref(), answering(graphql(pull(over))).api)
    const ctx = (nodes: unknown[]) => ({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] } })
    const ok = { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" }
    const conflicting = await read({ mergeable: "CONFLICTING" })
    expect(boardState(conflicting)).toBe("resolving_conflicts")
    const failed = await read(ctx([{ ...ok, conclusion: "FAILURE" }]))
    expect(failed.checks.failing).toEqual(["build"])
    expect(boardState(failed)).toBe("fixing_ci")
    expect(boardState(await read(ctx([{ ...ok, status: "WAITING", conclusion: null }])))).toBe("waiting_human")
    expect(boardState(await read({ ...ctx([ok]), reviewDecision: "CHANGES_REQUESTED" }))).toBe("addressing_review")
    expect(boardState(await read({ ...ctx([ok]), reviewDecision: "APPROVED" }))).toBe("ready_to_merge")
    expect(boardState(await read(ctx([ok])))).toBe("waiting_review")
    const merged = await read({ state: "MERGED" })
    expect(merged.state).toBe("MERGED")
    expect(boardState(merged)).toBeUndefined()
  })
  test("a status context (an older kind of check) counts by its state", async () => {
    const info = await prInfo(ref(), answering(graphql(pull({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "StatusContext", context: "ci/x", state: "FAILURE" }, { __typename: "StatusContext", context: "ci/y", state: "PENDING" }] } } } }] } }))).api)
    expect(info.checks).toMatchObject({ total: 2, fail: 1, pending: 1, failing: ["ci/x"] })
  })
  test("with no review decision from the repository, the latest review of each reviewer decides", async () => {
    const reviews = { nodes: [{ author: { login: "a" }, state: "APPROVED" }, { author: { login: "b" }, state: "CHANGES_REQUESTED" }, { author: { login: "a" }, state: "COMMENTED" }] }
    expect((await prInfo(ref(), answering(graphql(pull({ reviews }))).api)).review).toBe("CHANGES_REQUESTED")
  })
  test("no pull request in the answer is explained", async () => {
    await expect(prInfo(ref(), answering(graphql(null)).api)).rejects.toThrow(/not found, or no access/)
  })
})

describe("conversations", () => {
  const entry = (login: string, body: string) => ({ author: { login }, body, createdAt: "2026-12-21T10:00:00Z" })
  const data = graphql({
    reviewThreads: {
      nodes: [
        { id: "PRRT_open", isResolved: false, isOutdated: false, path: "src/parser.ts", line: 14, comments: { nodes: [entry("claude", "Rename this."), entry("alma", "Done.")] } },
        { id: "PRRT_done", isResolved: true, isOutdated: true, path: "README.md", line: null, comments: { nodes: [entry("claude", "Typo.")] } },
      ],
    },
    comments: { nodes: [entry("claude", "Looks good overall.")] },
    reviews: { nodes: [{ ...entry("claude", ""), state: "COMMENTED" }, { ...entry("bob", "Please add tests."), state: "CHANGES_REQUESTED" }] },
  })
  test("lists unresolved threads with the id pr_reply takes, then reviews and comments", async () => {
    const text = await conversations(ref(), false, answering(data).api)
    expect(text).toContain("Review threads (1 unresolved):")
    expect(text).toContain("- thread PRRT_open src/parser.ts:14")
    expect(text).toContain("    claude: Rename this.")
    expect(text).toContain("    alma: Done.")
    expect(text).not.toContain("Typo.")
    expect(text).toContain("Reviews (1):")
    expect(text).toContain("- bob CHANGES_REQUESTED: Please add tests.")
    expect(text).toContain("Comments (1):")
    expect(text).toContain("- claude: Looks good overall.")
  })
  test("all includes the resolved ones and marks them", async () => {
    const text = await conversations(ref(), true, answering(data).api)
    expect(text).toContain("Review threads (2):")
    expect(text).toContain("- thread PRRT_done README.md [resolved] [outdated]")
  })
})

describe("writing", () => {
  test("a reply goes into the thread, and resolving is a second call", async () => {
    const { api, calls } = answering({ data: { addPullRequestReviewThreadReply: { comment: { url: `${URL}#discussion_r1` } } } })
    expect(await replyToThread("PRRT_open", "Renamed.", true, api)).toEqual({ link: `${URL}#discussion_r1`, resolved: true })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ variables: { thread: "PRRT_open", body: "Renamed." } })
    expect(calls[1]).toMatchObject({ variables: { thread: "PRRT_open" } })
    const only = answering({ data: { addPullRequestReviewThreadReply: { comment: { url: "u" } } } })
    await replyToThread("PRRT_open", "Renamed.", false, only.api)
    expect(only.calls).toHaveLength(1)
  })
  test("a comment is an issue comment on the pull request, and the answer's link is returned", async () => {
    const { api, calls } = answering({}, { html_url: `${URL}#issuecomment-5` })
    expect(await commentOnPr(ref(), "@claude review this pull request.", api)).toBe(`${URL}#issuecomment-5`)
    expect(calls).toEqual([{ type: "rest", method: "POST", path: "repos/acme/app/issues/12/comments", body: { body: "@claude review this pull request." } }])
    expect(await commentOnPr(ref(), "x", answering({}, {}).api)).toBe(URL)
  })
  test("edit sends the title and the body, and needs one of them", async () => {
    const { api, calls } = answering({})
    await editPr(ref(), { title: "  New title ", body: "New body" }, api)
    expect(calls).toEqual([{ type: "rest", method: "PATCH", path: "repos/acme/app/pulls/12", body: { title: "New title", body: "New body" } }])
    await expect(editPr(ref(), {}, api)).rejects.toThrow(/pass a title, a body or both/)
    await expect(editPr(ref(), { title: "  " }, api)).rejects.toThrow(/must not be empty/)
    await expect(editPr(ref(), { title: "a\nb" }, api)).rejects.toThrow(/single line/)
  })
  test("close posts the comment first and then closes", async () => {
    const { api, calls } = answering({}, { html_url: "c" })
    expect(await closePr(ref(), "Superseded.", api)).toBe(URL)
    expect(calls.map((c) => (c.type === "rest" ? `${c.method} ${c.path}` : c.type))).toEqual(["POST repos/acme/app/issues/12/comments", "PATCH repos/acme/app/pulls/12"])
    expect(calls[1]).toMatchObject({ body: { state: "closed" } })
    const quiet = answering({})
    await closePr(ref(), "  ", quiet.api)
    expect(quiet.calls).toHaveLength(1)
  })
  test("who the token belongs to is the login the host reports", async () => {
    expect(await whoAmI(answering({}, { login: "claude-bot" }).api)).toBe("claude-bot")
    await expect(whoAmI(answering({}, {}).api)).rejects.toThrow(/did not say who/)
  })
})

describe("creating", () => {
  test("opens the pull request from the folder's branch against the repository's default branch, and returns its address", async () => {
    const { api, calls } = answering({}, { default_branch: "main", html_url: URL })
    expect(await createPr({ title: "T", body: "B" }, { path: "acme/app", branch: "feature/x" }, api)).toBe(URL)
    expect(calls[0]).toEqual({ type: "rest", method: "GET", path: "repos/acme/app", body: undefined })
    expect(calls[1]).toEqual({ type: "rest", method: "POST", path: "repos/acme/app/pulls", body: { title: "T", body: "B", head: "feature/x", base: "main", draft: false } })
  })
  test("a base, a head and a draft that were asked for are used, and no default branch is looked up", async () => {
    const { api, calls } = answering({}, { html_url: URL })
    await createPr({ title: "T", body: "B", base: "develop", head: "alma:feature/y", draft: true }, { path: "acme/app", branch: "other" }, api)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: "POST", body: { head: "alma:feature/y", base: "develop", draft: true } })
  })
  test("no branch, no default branch or no address from the host is an error with the way out", async () => {
    await expect(createPr({ title: "T", body: "B" }, { path: "a/b", branch: undefined }, answering({}).api)).rejects.toThrow(/pass `head`/)
    await expect(createPr({ title: "T", body: "B" }, { path: "a/b", branch: "x" }, answering({}, {}).api)).rejects.toThrow(/default branch/)
    await expect(createPr({ title: "T", body: "B", base: "main" }, { path: "a/b", branch: "x" }, answering({}, {}).api)).rejects.toThrow(/did not return/)
  })
})

describe("remotePath reads the repository out of every form of a git remote", () => {
  test("https, scp and ssh forms, with and without .git, and the host in lower case", () => {
    expect(remotePath("https://github.com/acme/app.git")).toEqual({ host: "github.com", path: "acme/app" })
    expect(remotePath("git@github.com:acme/app.git")).toEqual({ host: "github.com", path: "acme/app" })
    expect(remotePath("ssh://git@Code.Corp.com:2222/group/sub/app")).toEqual({ host: "code.corp.com", path: "group/sub/app" })
    expect(remotePath("https://user:token@gitlab.example.org/g/p.git")).toEqual({ host: "gitlab.example.org", path: "g/p" })
    expect(remotePath("https://github.com/acme/app/")).toEqual({ host: "github.com", path: "acme/app" })
  })
  test("something that is not a remote with an owner and a repository is nothing", () => {
    expect(remotePath("")).toBeUndefined()
    expect(remotePath("/srv/git/app.git")).toBeUndefined()
    expect(remotePath("https://github.com/app")).toBeUndefined()
  })
})

describe("viewPr", () => {
  test("shows the facts of the pull request, and the files when asked", async () => {
    const { api, calls } = answering(graphql(pull()))
    const text = await viewPr(ref(), true, api)
    expect(calls[0]).toMatchObject({ variables: { owner: "acme", name: "app", number: 12, files: true } })
    for (const line of ["#12 feat: add the parser (OPEN)", "Author: alma", "Branches: feature/parser -> main", "Labels: type: feature", "Assignees: alma", "Review requested from: claude, core", "Latest reviews: claude APPROVED", "Milestone: 19.8", "Changes: 3 files, +300 -6", "Files (2):", "  src/parser.ts (+290 -0)", "Adds the parser."]) expect(text).toContain(line)
  })
  test("without files it lists none, and a missing pull request is explained", async () => {
    expect(renderView(pull(), false)).not.toContain("Files (")
    await expect(viewPr(ref(), false, answering(graphql(null)).api)).rejects.toThrow(/not found, or no access/)
  })
})
