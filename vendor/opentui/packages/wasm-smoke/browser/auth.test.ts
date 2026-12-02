import { describe, expect, test } from "bun:test"
import { clearedCookie, COOKIE, createAuth, loginPage, sameOrigin, sessionCookie } from "./auth.ts"

const clock = () => {
  let time = 1_000_000
  return { now: () => time, advance: (ms: number) => (time += ms) }
}

const auth = (extra: Partial<Parameters<typeof createAuth>[0]> = {}) => {
  const time = clock()
  const checked: string[] = []
  const instance = createAuth({
    verify: async (password) => {
      checked.push(password)
      return password === "right"
    },
    now: time.now,
    ...extra,
  })
  return { instance, time, checked }
}

describe("createAuth", () => {
  test("a right password makes a session the cookie finds; a wrong one does not", async () => {
    const { instance } = auth()
    expect(await instance.login("1.1.1.1", "wrong")).toBeUndefined()
    const id = await instance.login("1.1.1.1", "right")
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(instance.session(`${COOKIE}=${id}`)?.password).toBe("right")
    expect(instance.session(`other=1; ${COOKIE}=${id}; x=y`)?.password).toBe("right")
    expect(instance.session(`${COOKIE}=deadbeef`)).toBeUndefined()
    expect(instance.session(null)).toBeUndefined()
  })

  test("session ids are random", async () => {
    const { instance } = auth()
    const a = await instance.login("a", "right")
    const b = await instance.login("a", "right")
    expect(a).not.toBe(b)
  })

  test("an empty password is refused without asking the server", async () => {
    const { instance, checked } = auth()
    expect(await instance.login("a", "")).toBeUndefined()
    expect(checked).toEqual([])
  })

  test("a verify that throws counts as a wrong password", async () => {
    const instance = createAuth({
      verify: async () => {
        throw new Error("server down")
      },
    })
    expect(await instance.login("a", "x")).toBeUndefined()
  })

  test("sessions expire after the idle time and are refreshed by use", async () => {
    const { instance, time } = auth({ ttl: 1000 })
    const id = (await instance.login("a", "right"))!
    time.advance(800)
    expect(instance.session(`${COOKIE}=${id}`)).toBeDefined()
    time.advance(800)
    expect(instance.session(`${COOKIE}=${id}`)).toBeDefined()
    time.advance(1001)
    expect(instance.session(`${COOKIE}=${id}`)).toBeUndefined()
    expect(instance.size).toBe(0)
  })

  test("logout drops the session", async () => {
    const { instance } = auth()
    const id = (await instance.login("a", "right"))!
    instance.logout(`${COOKIE}=${id}`)
    expect(instance.session(`${COOKIE}=${id}`)).toBeUndefined()
  })

  test("a client is locked out after too many wrong passwords, even for the right one", async () => {
    const { instance, checked } = auth({ attempts: 3, window: 60_000 })
    for (let i = 0; i < 3; i++) expect(await instance.login("9.9.9.9", "wrong")).toBeUndefined()
    expect(instance.lockedFor("9.9.9.9")).toBeGreaterThan(0)
    const before = checked.length
    expect(await instance.login("9.9.9.9", "right")).toBeUndefined()
    // The locked-out try never reaches the OpenCode server.
    expect(checked.length).toBe(before)
    // Another client is not affected.
    expect(await instance.login("8.8.8.8", "right")).toBeDefined()
  })

  test("the lockout ends after the window, and a success clears the count", async () => {
    const { instance, time } = auth({ attempts: 2, window: 1000 })
    await instance.login("c", "wrong")
    await instance.login("c", "wrong")
    expect(instance.lockedFor("c")).toBeGreaterThan(0)
    time.advance(1001)
    expect(instance.lockedFor("c")).toBe(0)
    expect(await instance.login("c", "right")).toBeDefined()
    await instance.login("c", "wrong")
    expect(instance.lockedFor("c")).toBe(0)
  })
})

describe("cookies and origin", () => {
  test("the session cookie is HttpOnly and SameSite=Strict, and Secure only over HTTPS", () => {
    const plain = sessionCookie("abc", { maxAgeSeconds: 60, secure: false })
    expect(plain).toBe("board_session=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=60")
    expect(sessionCookie("abc", { maxAgeSeconds: 60, secure: true })).toContain("; Secure")
    expect(clearedCookie(false)).toContain("Max-Age=0")
  })

  test("sameOrigin accepts this page's origin and rejects other sites and a missing Origin", () => {
    const request = (headers: Record<string, string>) => new Request("http://board.test:8130/login", { method: "POST", headers })
    expect(sameOrigin(request({ origin: "http://board.test:8130", host: "board.test:8130" }))).toBe(true)
    expect(sameOrigin(request({ origin: "http://evil.test", host: "board.test:8130" }))).toBe(false)
    expect(sameOrigin(request({ host: "board.test:8130" }))).toBe(false)
    expect(sameOrigin(request({ origin: "not a url", host: "board.test:8130" }))).toBe(false)
  })

  test("the login page escapes the message it shows", () => {
    const page = loginPage(`<script>alert("x")</script>`)
    expect(page).not.toContain("<script>alert")
    expect(page).toContain("&lt;script&gt;")
    expect(page).toContain('type="password"')
  })
})
