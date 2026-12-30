import { describe, expect, test } from "bun:test"
import { chooseTarget, remoteOrder } from "../src/forge/target.ts"

// The layout of slime_os: a clone of a fork, with the repository the work is for as "upstream".
const fork = { origin: "https://github.com/LmanTW/slime_os.git", upstream: "https://github.com/iceice666/slime_os.git" }

describe("which repository a new request goes to", () => {
  test("a fork's clone opens it on the upstream repository, not on the fork (the 422 that was reported)", () => {
    const { target } = chooseTarget({ remotes: fork, branch: "plan/x", tracking: "upstream", pushedTo: ["upstream"] })
    expect(target).toMatchObject({ host: "github.com", path: "iceice666/slime_os", remote: "upstream" })
  })
  test("the branch is on upstream, so the head is a plain branch name there", () => {
    const { head } = chooseTarget({ remotes: fork, branch: "plan/x", tracking: "upstream", pushedTo: ["upstream"] })
    expect(head).toEqual({ branch: "plan/x" })
  })
  test("a branch pushed only to the fork is opened as fork-owner:branch on the upstream repository", () => {
    const { target, head, notes } = chooseTarget({ remotes: fork, branch: "feat/y", tracking: "origin", pushedTo: ["origin"] })
    expect(target.path).toBe("iceice666/slime_os")
    expect(head).toEqual({ branch: "feat/y", owner: "LmanTW" })
    expect(notes.join(" ")).toContain("LmanTW:feat/y")
  })
  test("a branch on both takes the target's own remote", () => {
    const { head } = chooseTarget({ remotes: fork, branch: "z", pushedTo: ["origin", "upstream"] })
    expect(head).toEqual({ branch: "z" })
  })
  test("a branch that is nowhere yet is a plain name: the host will say it is missing, which is the truth", () => {
    expect(chooseTarget({ remotes: fork, branch: "new", pushedTo: [] }).head).toEqual({ branch: "new" })
  })
  test("a clone of the repository itself has one remote and uses it", () => {
    const { target, notes } = chooseTarget({ remotes: { origin: "git@github.com:acme/app.git" }, branch: "b", tracking: "origin", pushedTo: ["origin"] })
    expect(target).toMatchObject({ path: "acme/app", remote: "origin" })
    expect(notes).toEqual([])
  })
  test("without upstream, github comes before origin, and any other remote after them", () => {
    expect(remoteOrder(["zed", "origin", "github", "alpha"])).toEqual(["github", "origin", "alpha", "zed"])
    expect(remoteOrder(["origin", "upstream"])).toEqual(["upstream", "origin"])
    expect(chooseTarget({ remotes: { origin: "https://github.com/a/one.git", github: "https://github.com/a/two.git" }, branch: undefined }).target.path).toBe("a/two")
  })
  test("a remote that is not a repository address is skipped", () => {
    const { target } = chooseTarget({ remotes: { upstream: "/srv/git/app.git", origin: "https://github.com/a/one.git" }, branch: undefined })
    expect(target.path).toBe("a/one")
    expect(() => chooseTarget({ remotes: { origin: "/srv/git/app.git" }, branch: "b" })).toThrow(/No git remote/)
    expect(() => chooseTarget({ remotes: {}, branch: "b" })).toThrow(/it has none/)
  })
  test("GitLab remotes work the same, with subgroups in the path", () => {
    const { target } = chooseTarget({ remotes: { origin: "git@gitlab.com:me/fork.git", upstream: "https://gitlab.com/group/sub/app.git" }, branch: "b", pushedTo: ["upstream"] })
    expect(target).toMatchObject({ host: "gitlab.com", path: "group/sub/app" })
  })
  test("a request cannot cross hosts", () => {
    expect(() => chooseTarget({ remotes: { upstream: "https://github.com/a/app.git", origin: "https://gitlab.com/me/app.git" }, branch: "b", tracking: "origin", pushedTo: ["origin"] })).toThrow(/cannot cross hosts/)
  })
})

describe("an explicit repository", () => {
  test("repo overrides the remotes, on the host of the preferred remote", () => {
    const { target } = chooseTarget({ remotes: fork, branch: "b", pushedTo: ["upstream"], repo: "someone/else" })
    expect(target).toEqual({ host: "github.com", path: "someone/else" })
  })
  test("a .git suffix and slashes are tolerated, and something that is not owner/name is refused", () => {
    expect(chooseTarget({ remotes: fork, branch: undefined, repo: " /a/b.git/ " }).target.path).toBe("a/b")
    expect(() => chooseTarget({ remotes: fork, branch: "b", repo: "justone" })).toThrow(/owner\/name/)
    expect(() => chooseTarget({ remotes: fork, branch: "b", repo: "a b/c" })).toThrow(/owner\/name/)
  })
  test("the branch on the fork is still named by its owner when the target is overridden", () => {
    const { head } = chooseTarget({ remotes: fork, branch: "b", tracking: "origin", pushedTo: ["origin"], repo: "iceice666/slime_os" })
    expect(head).toEqual({ branch: "b", owner: "LmanTW" })
  })
})
