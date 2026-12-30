import { describe, expect, test } from "bun:test"
import type { PublicAccount } from "../src/forge/accounts.ts"
import { describeAccount, tokenHelp, usedHere } from "../src/view/accounts.tsx"

const account = (over: Partial<PublicAccount> = {}): PublicAccount => ({ id: "github:github.com:alma", kind: "github", host: "github.com", login: "alma", addedAt: 1, default: false, pinned: false, source: "saved", refused: false, ...over })

describe("which account a project uses", () => {
  test("the pinned one on a host, else the host's default, else the first", () => {
    const a = account({ id: "a", login: "a", default: true })
    const b = account({ id: "b", login: "b" })
    expect([...usedHere([a, b])]).toEqual(["a"])
    expect([...usedHere([a, { ...b, pinned: true }])]).toEqual(["b"])
    expect([...usedHere([{ ...a, default: false }, b])]).toEqual(["a"])
  })
  test("each host has its own, and a host with none has nothing", () => {
    const hub = account({ id: "h", default: true })
    const lab = account({ id: "l", kind: "gitlab", host: "gitlab.com", default: true })
    const work = account({ id: "w", kind: "gitlab", host: "code.corp.com", pinned: true })
    expect([...usedHere([hub, lab, work])].sort()).toEqual(["h", "l", "w"])
    expect([...usedHere([])]).toEqual([])
  })
})

describe("the account row", () => {
  test("says the host first and only what is true, short enough for a phone", () => {
    expect(describeAccount(account())).toBe("github.com")
    expect(describeAccount(account({ default: true, pinned: true }))).toBe("github.com · default · pinned")
    expect(describeAccount(account({ source: "env", refused: true }))).toBe("github.com · env · refused")
  })
  test("never carries a token, whatever the account has", () => {
    const sneaky = { ...account(), token: "ghp_secret" } as PublicAccount
    expect(describeAccount(sneaky)).not.toContain("ghp_secret")
  })
})

describe("the account row when the host is already known", () => {
  test("the switch popup is for one host, so the row leaves the host out", () => {
    expect(describeAccount(account({ default: true }), true)).toBe("default")
    expect(describeAccount(account({ pinned: true }), true)).toBe("pinned")
    expect(describeAccount(account(), true)).toBe("")
  })
})

describe("the help for making a token", () => {
  test("GitHub asks for pull request access and says where to make it, on the host asked about", () => {
    const help = tokenHelp("github", "code.corp.com")
    expect(help.url).toBe("https://code.corp.com/settings/personal-access-tokens/new")
    expect(help.lines.join(" ")).toContain("Pull requests (read/write)")
  })
  test("GitLab asks for the api scope, because read_api cannot comment", () => {
    const help = tokenHelp("gitlab", "gitlab.example.org")
    expect(help.url).toContain("https://gitlab.example.org/-/user_settings/personal_access_tokens")
    expect(help.url).toContain("scopes=api")
    expect(help.lines.join(" ")).toContain("read_api cannot comment")
  })
})
