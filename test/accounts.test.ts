import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { AccountStore, envNames, hostEnvName } from "../src/forge/accounts.ts"
import { createForgeApi, endpoints, ForgeError, NotSignedInError } from "../src/forge/http.ts"

const store = (env: Record<string, string> = {}, file = join(mkdtempSync(join(tmpdir(), "board-accounts-")), "accounts.json")) => ({ file, accounts: new AccountStore({ file, env, cli: false }) })
const add = (s: AccountStore, login: string, host = "github.com", kind: "github" | "gitlab" = "github", token = `tok-${login}`) => s.add({ kind, host, login, token })

describe("the account list", () => {
  test("starts empty, and an added account is listed without its token", () => {
    const { accounts } = store()
    expect(accounts.list()).toEqual([])
    const id = add(accounts, "alma")
    const [item] = accounts.list()
    expect(item).toMatchObject({ id, kind: "github", host: "github.com", login: "alma", default: true, pinned: false, source: "saved", refused: false })
    expect(JSON.stringify(accounts.list())).not.toContain("tok-alma")
  })
  test("the first account on a host is its default, a later one is not, and the default can be changed", () => {
    const { accounts } = store()
    const a = add(accounts, "alma")
    const b = add(accounts, "bot")
    expect(accounts.list().map((x) => [x.login, x.default])).toEqual([["alma", true], ["bot", false]])
    accounts.setDefault(b)
    expect(accounts.list().map((x) => [x.login, x.default])).toEqual([["alma", false], ["bot", true]])
    expect(accounts.resolve("p", "github.com", "github")!.id).toBe(b)
    expect(a).not.toBe(b)
  })
  test("accounts on different platforms and hosts are separate, each with its own default", () => {
    const { accounts } = store()
    add(accounts, "alma")
    add(accounts, "alma", "gitlab.com", "gitlab")
    add(accounts, "carol", "code.corp.com", "gitlab")
    expect(accounts.list().filter((a) => a.default).map((a) => a.host).sort()).toEqual(["code.corp.com", "github.com", "gitlab.com"])
    expect(accounts.resolve("p", "code.corp.com", "gitlab")!.login).toBe("carol")
    expect(accounts.resolve("p", "other.example", "github")).toBeUndefined()
  })
  test("adding the same login on the same host again replaces its token, it does not add a second account", () => {
    const { accounts } = store()
    const id = add(accounts, "alma", "github.com", "github", "old")
    expect(add(accounts, "Alma", "github.com", "github", "new")).toBe(id)
    expect(accounts.list()).toHaveLength(1)
    expect(accounts.resolve(undefined, "github.com", "github")!.token).toBe("new")
  })
  test("a bad token or host is refused before anything is stored", () => {
    const { accounts, file } = store()
    expect(() => accounts.add({ kind: "github", host: "github.com", login: "a", token: "  " })).toThrow(/empty/)
    expect(() => accounts.add({ kind: "github", host: "github.com", login: "a", token: "two words" })).toThrow(/no spaces/)
    expect(() => accounts.add({ kind: "github", host: "http://github.com/x", login: "a", token: "t" })).toThrow(/not a host/)
    expect(() => accounts.add({ kind: "github", host: "github.com", login: " ", token: "t" })).toThrow(/no login/)
    expect(() => readFileSync(file)).toThrow()
  })
})

describe("a project uses one account per host", () => {
  test("it uses the host's default, and its own pin when it has one", () => {
    const { accounts } = store()
    const personal = add(accounts, "alma")
    const work = add(accounts, "alma-work")
    expect(accounts.resolve("project-a", "github.com", "github")!.id).toBe(personal)
    accounts.pin("project-b", work)
    expect(accounts.resolve("project-b", "github.com", "github")!.id).toBe(work)
    expect(accounts.resolve("project-a", "github.com", "github")!.id).toBe(personal)
    expect(accounts.list("project-b").map((a) => [a.login, a.pinned])).toEqual([["alma", false], ["alma-work", true]])
    expect(accounts.list("project-a").some((a) => a.pinned)).toBe(false)
  })
  test("unpinning goes back to the default, and the pin is per host", () => {
    const { accounts } = store()
    add(accounts, "alma")
    const work = add(accounts, "work")
    const lab = add(accounts, "alma", "gitlab.com", "gitlab")
    accounts.pin("p", work)
    accounts.pin("p", lab)
    expect(accounts.resolve("p", "gitlab.com", "gitlab")!.id).toBe(lab)
    accounts.pin("p", null, "github.com")
    expect(accounts.resolve("p", "github.com", "github")!.login).toBe("alma")
    expect(accounts.resolve("p", "gitlab.com", "gitlab")!.id).toBe(lab)
    expect(() => accounts.pin("p", null)).toThrow(/which host/)
    expect(() => accounts.pin("p", "github:github.com:nobody")).toThrow(/No such account/)
  })
  test("removing an account moves the default on, and drops the pins that pointed at it", () => {
    const { accounts } = store()
    const a = add(accounts, "alma")
    const b = add(accounts, "bot")
    accounts.pin("p", a)
    expect(accounts.remove(a)).toBe(true)
    expect(accounts.resolve("p", "github.com", "github")!.id).toBe(b)
    expect(accounts.list().map((x) => [x.login, x.default])).toEqual([["bot", true]])
    expect(accounts.remove(b)).toBe(true)
    expect(accounts.resolve("p", "github.com", "github")).toBeUndefined()
    expect(accounts.remove(b)).toBe(false)
  })
})

describe("tokens from the environment", () => {
  test("a general variable counts for its own platform's main host only, a host variable for that host", () => {
    expect(envNames("github.com", "github")).toEqual(["THE_BOARD_TOKEN_GITHUB_COM", "GITHUB_TOKEN", "GH_TOKEN"])
    expect(envNames("code.corp.com", "github")).toEqual(["THE_BOARD_TOKEN_CODE_CORP_COM"])
    expect(envNames("gitlab.com", "gitlab")).toContain("GITLAB_TOKEN")
    expect(hostEnvName("code.corp.com:8443")).toBe("THE_BOARD_TOKEN_CODE_CORP_COM_8443")
  })
  test("it is used when no account was added, and an added account wins over it", () => {
    const { accounts } = store({ GITHUB_TOKEN: "from-env" })
    expect(accounts.resolve("p", "github.com", "github")).toMatchObject({ token: "from-env", source: "env" })
    expect(accounts.list()).toMatchObject([{ host: "github.com", source: "env", default: true }])
    add(accounts, "alma", "github.com", "github", "saved-token")
    expect(accounts.resolve("p", "github.com", "github")).toMatchObject({ token: "saved-token", source: "saved" })
    expect(accounts.list().map((a) => a.source)).toEqual(["saved"])
  })
  test("GITHUB_TOKEN is never offered to another host", () => {
    expect(store({ GITHUB_TOKEN: "t" }).accounts.resolve("p", "code.corp.com", "github")).toBeUndefined()
  })
})

describe("a token the host refused", () => {
  test("is skipped until it is replaced", () => {
    const { accounts } = store()
    const id = add(accounts, "alma", "github.com", "github", "bad")
    const seen: number[] = []
    accounts.onChange(() => void seen.push(1))
    accounts.reject(id, "bad")
    expect(accounts.resolve("p", "github.com", "github")).toBeUndefined()
    expect(accounts.list()[0]!.refused).toBe(true)
    expect(seen.length).toBe(1)
    add(accounts, "alma", "github.com", "github", "good")
    expect(accounts.resolve("p", "github.com", "github")!.token).toBe("good")
    expect(accounts.list()[0]!.refused).toBe(false)
  })
  test("another account on the host is used meanwhile", () => {
    const { accounts } = store()
    const a = add(accounts, "alma", "github.com", "github", "bad")
    add(accounts, "bot", "github.com", "github", "fine")
    accounts.reject(a, "bad")
    expect(accounts.resolve("p", "github.com", "github")!.login).toBe("bot")
  })
})

describe("the file", () => {
  test("only its owner can read it, and what was saved is there after a restart", () => {
    const { accounts, file } = store()
    add(accounts, "alma")
    if (process.platform === "win32") {
      const listing = Bun.spawnSync(["icacls", file], { windowsHide: true }).stdout.toString()
      const rights = listing.match(/\S+:(\(\w+\))+/g) ?? []
      // Says which entries are there when it is not the owner alone: a count shows nothing of who else can read the file.
      if (rights.length !== 1) throw new Error(`Expected the owner alone in the access list of ${file}, got ${rights.length} entries: ${JSON.stringify(listing)}`)
      const me = Bun.spawnSync(["whoami"], { windowsHide: true }).stdout.toString().trim().toLowerCase()
      expect(rights[0]!.toLowerCase()).toBe(`${me}:(f)`)
    } else expect(statSync(file).mode & 0o777).toBe(0o600)
    const again = new AccountStore({ file, env: {}, cli: false })
    expect(again.resolve("p", "github.com", "github")!.token).toBe("tok-alma")
  })
  test("a broken or foreign file is an empty list, not an error", () => {
    const { file } = store()
    require("node:fs").writeFileSync(file, "{nope")
    expect(new AccountStore({ file, env: {}, cli: false }).list()).toEqual([])
    require("node:fs").writeFileSync(file, JSON.stringify({ accounts: "x" }))
    expect(new AccountStore({ file, env: {}, cli: false }).list()).toEqual([])
  })
  test("listeners hear about every change", () => {
    const { accounts } = store()
    let heard = 0
    accounts.onChange(() => void heard++)
    const id = add(accounts, "alma")
    accounts.setDefault(id)
    accounts.pin("p", id)
    accounts.remove(id)
    expect(heard).toBe(4)
  })
})

describe("importing a CLI's login", () => {
  test("is offered, not applied, and only when a CLI is configured", async () => {
    const dir = mkdtempSync(join(tmpdir(), "board-accounts-"))
    const withCli = new AccountStore({ file: join(dir, "a.json"), env: {}, cli: async (host) => (host === "github.com" ? "gho_cli" : undefined) })
    expect(await withCli.importable("github.com", "github")).toBe("gho_cli")
    expect(await withCli.importable("gitlab.com", "gitlab")).toBeUndefined()
    expect(withCli.list()).toEqual([])
    expect(await store().accounts.importable("github.com", "github")).toBeUndefined()
  })
})

describe("the API client", () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers })
  const client = (kind: "github" | "gitlab", host: string, respond: (url: string, init: RequestInit) => Response | Promise<Response>, token: string | null = "secret-token") => {
    const calls: { url: string; init: RequestInit }[] = []
    let rejected = 0
    const api = createForgeApi({
      kind,
      host,
      token: async () => token ?? undefined,
      rejected: () => void rejected++,
      hint: "Add an account.",
      fetch: (async (url: string, init: RequestInit) => (calls.push({ url, init }), respond(url, init))) as unknown as typeof fetch,
    })
    return { api, calls, rejected: () => rejected }
  }

  test("each platform and host has its own API roots", () => {
    expect(endpoints("github", "github.com")).toEqual({ rest: "https://api.github.com", graphql: "https://api.github.com/graphql" })
    expect(endpoints("github", "acme.ghe.com").rest).toBe("https://api.acme.ghe.com")
    expect(endpoints("github", "git.corp.com")).toEqual({ rest: "https://git.corp.com/api/v3", graphql: "https://git.corp.com/api/graphql" })
    expect(endpoints("gitlab", "gitlab.example.org")).toEqual({ rest: "https://gitlab.example.org/api/v4", graphql: "https://gitlab.example.org/api/graphql" })
  })
  test("a request carries the token in a header, and GraphQL posts the query with its variables", async () => {
    const { api, calls } = client("github", "github.com", () => answer(200, { data: { viewer: { login: "alma" } } }))
    expect((await api.graphql("{ viewer { login } }", { n: 1 })).data.viewer.login).toBe("alma")
    expect(calls[0]!.url).toBe("https://api.github.com/graphql")
    expect(calls[0]!.init.method).toBe("POST")
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer secret-token")
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ query: "{ viewer { login } }", variables: { n: 1 } })
    expect(calls[0]!.url).not.toContain("secret-token")
  })
  test("REST goes to the platform's root with the method and body asked for", async () => {
    const { api, calls } = client("gitlab", "gitlab.example.org", () => answer(200, { id: 9 }))
    expect(await api.rest("PUT", "projects/g%2Fp/merge_requests/3", { title: "T" })).toEqual({ id: 9 })
    expect(calls[0]!.url).toBe("https://gitlab.example.org/api/v4/projects/g%2Fp/merge_requests/3")
    expect(calls[0]!.init.method).toBe("PUT")
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ title: "T" })
  })
  test("with no token it says to add an account, and sends nothing", async () => {
    const { api, calls } = client("github", "github.com", () => answer(200, {}), null)
    const error = await api.rest("GET", "user").catch((e) => e)
    expect(error).toBeInstanceOf(NotSignedInError)
    expect(error.message).toContain("Not signed in to GitHub (github.com). Add an account.")
    expect(calls).toEqual([])
  })
  test("a 401 marks the account refused and says so", async () => {
    const { api, rejected } = client("github", "github.com", () => answer(401, { message: "Bad credentials" }))
    const error = await api.rest("GET", "user").catch((e) => e)
    expect(error).toBeInstanceOf(NotSignedInError)
    expect(error.rejected).toBe(true)
    expect(error.message).toContain("refused the token (401)")
    expect(rejected()).toBe(1)
  })
  test("rate limits, missing access and other errors are told apart, and never echo the token", async () => {
    const limited = client("github", "github.com", () => answer(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1798603200" }))
    expect(await limited.api.rest("GET", "user").catch((e) => e.message)).toContain("rate limiting this token until")
    const denied = client("github", "github.com", () => answer(403, { message: "Resource not accessible by personal access token" }))
    expect(await denied.api.rest("POST", "repos/o/r/issues/1/comments").catch((e) => e.message)).toContain("may lack the permission")
    const missing = client("github", "github.com", () => answer(404, { message: "Not Found" }))
    expect(await missing.api.rest("GET", "repos/o/none").catch((e) => e.message)).toContain("not found, or the token has no access")
    const broken = client("gitlab", "gitlab.com", () => answer(500, "upstream failure secret-token"))
    const message = await broken.api.rest("GET", "user").catch((e) => e.message)
    expect(message).toContain("answered 500")
    for (const text of [await limited.api.rest("GET", "x").catch((e) => e.message), message]) expect(String(text).includes("Bearer")).toBe(false)
  })
  test("GraphQL errors are thrown with the host's words", async () => {
    const { api } = client("gitlab", "gitlab.com", () => answer(200, { errors: [{ message: "Field x doesn't exist" }] }))
    await expect(api.graphql("{ x }", {})).rejects.toThrow("Field x doesn't exist")
  })
  test("a redirect inside the host is followed, one to another host is not, and the token does not go there", async () => {
    const calls: string[] = []
    const same = createForgeApi({ kind: "github", host: "github.com", token: async () => "t", fetch: (async (url: string) => (calls.push(url), url.endsWith("/old") ? new Response(null, { status: 301, headers: { location: "https://api.github.com/new" } }) : answer(200, { ok: true }))) as unknown as typeof fetch })
    expect(await same.rest("GET", "old")).toEqual({ ok: true })
    expect(calls).toEqual(["https://api.github.com/old", "https://api.github.com/new"])
    const away: string[] = []
    const other = createForgeApi({ kind: "github", host: "github.com", token: async () => "t", fetch: (async (url: string) => (away.push(url), new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }))) as unknown as typeof fetch })
    const error = await other.rest("GET", "old").catch((e) => e)
    expect(error).toBeInstanceOf(ForgeError)
    expect(error.message).toContain("redirected to another host")
    expect(away).toEqual(["https://api.github.com/old"])
  })
  test("an answer that is not JSON is an error, and an empty one is an empty object", async () => {
    expect(await client("github", "github.com", () => answer(204, "")).api.rest("DELETE", "x")).toEqual({})
    expect(await client("github", "github.com", () => answer(200, "<html>")).api.rest("GET", "x").catch((e) => e.message)).toContain("not JSON")
  })
})
