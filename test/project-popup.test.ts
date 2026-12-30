import { describe, expect, test } from "bun:test"
import { AccountStore } from "../src/forge/accounts.ts"
import { accountOfProject, accountsForProjects, cachedOrigins } from "../src/forge/project-accounts.ts"
import { bindMatches } from "../src/view/keys.ts"
import { projectAccountLabel } from "../src/view/project-accounts.ts"
import { matchesQuery } from "../src/view/search.ts"

describe("searching a dialog's rows", () => {
  const row = ["billing-service", "/home/someone/work/clients/acme-corporation/internal/billing-service", "alma · gitlab.example.org"]
  test("nothing typed shows everything", () => {
    expect(matchesQuery("", row)).toBe(true)
    expect(matchesQuery("   ", row)).toBe(true)
  })
  test("every word typed has to be somewhere in the row, in any order, ignoring case", () => {
    expect(matchesQuery("BILL", row)).toBe(true)
    expect(matchesQuery("acme billing", row)).toBe(true)
    expect(matchesQuery("billing acme", row)).toBe(true)
    expect(matchesQuery("acme nowhere", row)).toBe(false)
  })
  test("the path and the account at the right are searched too, not only the name", () => {
    expect(matchesQuery("clients/acme", row)).toBe(true)
    expect(matchesQuery("gitlab.example", row)).toBe(true)
    expect(matchesQuery("alma", row)).toBe(true)
  })
  test("a row with no description or aside is searched by its title", () => {
    expect(matchesQuery("add", ["Add an account…", undefined, undefined])).toBe(true)
    expect(matchesQuery("remove", ["Add an account…", undefined, undefined])).toBe(false)
  })
})

describe("a binding like ctrl+a", () => {
  test("matches that key with exactly those modifiers", () => {
    expect(bindMatches("ctrl+a", { name: "a", ctrl: true })).toBe(true)
    expect(bindMatches("CTRL+A", { name: "a", ctrl: true })).toBe(true)
  })
  test("a plain letter, or other modifiers, are not it: the letter belongs to the search box", () => {
    expect(bindMatches("ctrl+a", { name: "a" })).toBe(false)
    expect(bindMatches("ctrl+a", { name: "a", ctrl: true, shift: true })).toBe(false)
    expect(bindMatches("ctrl+a", { name: "a", meta: true })).toBe(false)
    expect(bindMatches("ctrl+a", { name: "b", ctrl: true })).toBe(false)
  })
  test("a binding with no modifier is the plain key, alt is meta", () => {
    expect(bindMatches("a", { name: "a" })).toBe(true)
    expect(bindMatches("a", { name: "a", ctrl: true })).toBe(false)
    expect(bindMatches("alt+x", { name: "x", meta: true })).toBe(true)
  })
})

describe("the account shown at the right of a project", () => {
  const row = (over: Record<string, unknown> = {}) => ({ directory: "/p", host: "github.com", kind: "github" as const, login: "alma", state: "account" as const, ...over })
  test("the login, and the host only when it is not the main one of its platform", () => {
    expect(projectAccountLabel(row())).toBe("alma")
    expect(projectAccountLabel(row({ host: "gitlab.com", kind: "gitlab" }))).toBe("alma")
    expect(projectAccountLabel(row({ host: "code.corp.com", kind: "gitlab", login: "carol" }))).toBe("carol · code.corp.com")
  })
  test("a host with no account says so, an env token is named, and a folder with no remote shows nothing", () => {
    expect(projectAccountLabel(row({ state: "none", login: null }))).toBe("no account")
    expect(projectAccountLabel(row({ login: "" }))).toBe("env token")
    expect(projectAccountLabel(row({ state: "no-remote", host: null, kind: null, login: null }))).toBeUndefined()
    expect(projectAccountLabel(undefined)).toBeUndefined()
  })
})

describe("which account each project signs in with", () => {
  const origins: Record<string, string | undefined> = {
    "/work/app": "git@github.com:acme/app.git",
    "/work/api": "https://github.com/acme/api.git",
    "/work/lab": "https://gitlab.com/g/lab.git",
    "/work/corp": "ssh://git@code.corp.com/g/corp.git",
    "/work/local": undefined,
  }
  const make = () => {
    const accounts = new AccountStore({ file: `/tmp/opencode/project-accounts-${Math.random().toString(36).slice(2)}.json`, env: {}, cli: false })
    const personal = accounts.add({ kind: "github", host: "github.com", login: "alma", token: "t1" })
    const work = accounts.add({ kind: "github", host: "github.com", login: "alma-work", token: "t2" })
    accounts.add({ kind: "gitlab", host: "gitlab.com", login: "alma-lab", token: "t3" })
    return { accounts, personal, work }
  }
  const projects = Object.keys(origins).map((directory, i) => ({ id: `p${i}`, directory }))
  const ask = (accounts: AccountStore, gitlabHosts: string[] = []) => accountsForProjects({ accounts, projects, originOf: async (d) => origins[d], gitlabHosts })

  test("the host comes from the git remote and the account from the host's default", async () => {
    const { accounts } = make()
    const rows = Object.fromEntries((await ask(accounts)).map((r) => [r.directory, r]))
    expect(rows["/work/app"]).toMatchObject({ host: "github.com", kind: "github", login: "alma", state: "account" })
    expect(rows["/work/api"]).toMatchObject({ host: "github.com", login: "alma" })
    expect(rows["/work/lab"]).toMatchObject({ host: "gitlab.com", kind: "gitlab", login: "alma-lab" })
  })
  test("a project pinned to another account shows that one, and only that project", async () => {
    const { accounts, work } = make()
    accounts.pin("p0", work)
    const rows = Object.fromEntries((await ask(accounts)).map((r) => [r.directory, r]))
    expect(rows["/work/app"]!.login).toBe("alma-work")
    expect(rows["/work/api"]!.login).toBe("alma")
  })
  test("a host with no account, and a folder with no remote, are told apart", async () => {
    const { accounts } = make()
    const rows = Object.fromEntries((await ask(accounts)).map((r) => [r.directory, r]))
    expect(rows["/work/corp"]).toMatchObject({ host: "code.corp.com", state: "none", login: null })
    expect(rows["/work/local"]).toMatchObject({ host: null, state: "no-remote" })
    // a self-hosted GitLab named in the options is GitLab, so its account is looked up there
    const lab = new AccountStore({ file: `/tmp/opencode/project-accounts-${Math.random().toString(36).slice(2)}.json`, env: {}, cli: false })
    lab.add({ kind: "gitlab", host: "code.corp.com", login: "carol", token: "t" })
    expect((await ask(lab, ["code.corp.com"])).find((r) => r.directory === "/work/corp")).toMatchObject({ kind: "gitlab", login: "carol" })
  })
  test("a folder git cannot read does not stop the others, and no row carries a token", async () => {
    const { accounts } = make()
    const rows = await accountsForProjects({ accounts, projects, originOf: async (d) => (d === "/work/app" ? Promise.reject(new Error("boom")) : origins[d]) })
    expect(rows).toHaveLength(projects.length)
    expect(rows.find((r) => r.directory === "/work/app")!.state).toBe("no-remote")
    expect(JSON.stringify(rows)).not.toMatch(/t1|t2|t3/)
  })
  test("each folder's remote is read once a minute, not once per question", async () => {
    let reads = 0
    let clock = 0
    const read = cachedOrigins(async () => (reads++, "git@github.com:a/b.git"), 60_000, () => clock)
    await read("/x")
    await read("/x")
    await read("/y")
    expect(reads).toBe(2)
    clock = 61_000
    await read("/x")
    expect(reads).toBe(3)
  })
})

describe("the account of the open project, with the ones it could switch to", () => {
  const make = () => {
    const accounts = new AccountStore({ file: `/tmp/opencode/project-account-${Math.random().toString(36).slice(2)}.json`, env: {}, cli: false })
    const personal = accounts.add({ kind: "github", host: "github.com", login: "alma", token: "t1" })
    const work = accounts.add({ kind: "github", host: "github.com", login: "alma-work", token: "t2" })
    accounts.add({ kind: "gitlab", host: "gitlab.com", login: "alma-lab", token: "t3" })
    return { accounts, personal, work }
  }
  const ask = (accounts: AccountStore, remote: string | undefined) => accountOfProject({ accounts, projectID: "p1", directory: "/work/app", originOf: async () => remote })

  test("it names the account in use and lists only the accounts on the project's own host", async () => {
    const { accounts } = make()
    const result = await ask(accounts, "git@github.com:acme/app.git")
    expect(result).toMatchObject({ host: "github.com", kind: "github", login: "alma", state: "account" })
    expect(result.choices.map((c) => c.login)).toEqual(["alma", "alma-work"])
    expect(result.choices.every((c) => c.host === "github.com")).toBe(true)
  })
  test("switching the account is a pin: the project then uses it, and the choices say which one is pinned", async () => {
    const { accounts, work } = make()
    accounts.pin("p1", work)
    const result = await ask(accounts, "git@github.com:acme/app.git")
    expect(result.login).toBe("alma-work")
    expect(result.choices.find((c) => c.pinned)!.login).toBe("alma-work")
    accounts.pin("p1", null, "github.com")
    expect((await ask(accounts, "git@github.com:acme/app.git")).login).toBe("alma")
  })
  test("a host with no account has no login and no choices, and a folder with no remote is nothing to sign in to", async () => {
    const { accounts } = make()
    expect(await ask(accounts, "ssh://git@code.corp.com/g/p.git")).toMatchObject({ host: "code.corp.com", state: "none", login: null, choices: [] })
    expect(await ask(accounts, undefined)).toMatchObject({ host: null, state: "no-remote", choices: [] })
  })
  test("nothing in it is a token", async () => {
    const { accounts } = make()
    expect(JSON.stringify(await ask(accounts, "git@github.com:acme/app.git"))).not.toMatch(/t1|t2|t3/)
  })
})
