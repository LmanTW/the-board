import { describe, expect, test } from "bun:test"
import { exchangeForSession, hasSession, passwordWorks, signInQuietly, submitPassword } from "./board-signin.ts"

// A stand-in for OpenCode's server: /api/info is 200 for the right Basic password or a session cookie that
// /auth/connect/<code> hands out once /api/pair gave the code.
function server(options: { pairing?: boolean; cookieWorks?: boolean } = {}) {
  const { pairing = true, cookieWorks = true } = options
  let cookie = false
  const calls: string[] = []
  const send = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    calls.push(`${init.method ?? "GET"} ${url}`)
    const headers = new Headers(init.headers)
    if (url === "/api/info") {
      const ok = headers.get("authorization") === `Basic ${btoa("opencode:right")}` || (cookie && init.credentials !== "omit")
      return new Response("{}", { status: ok ? 200 : 401 })
    }
    if (url === "/api/pair") {
      if (!pairing || headers.get("authorization") !== `Basic ${btoa("opencode:right")}`) return new Response("{}", { status: 401 })
      return Response.json({ code: "abc" })
    }
    if (url === "/auth/connect/abc") {
      expect(headers.get("accept")).toBe("text/html")
      expect(init.redirect).toBe("manual")
      cookie = cookieWorks
      return new Response(null, { status: 302 })
    }
    return new Response("not found", { status: 404 })
  }) as typeof fetch
  return { send, calls, hasCookie: () => cookie }
}

describe("board sign-in", () => {
  test("no cookie yet: not signed in", async () => {
    const { send } = server()
    expect(await hasSession(send)).toBe(false)
    expect(await signInQuietly(send)).toBeUndefined()
  })

  test("only the right password is accepted", async () => {
    const { send } = server()
    expect(await passwordWorks("right", send)).toBe(true)
    expect(await passwordWorks("wrong", send)).toBe(false)
  })

  test("a right password becomes a session cookie and is not kept", async () => {
    const { send, hasCookie } = server()
    expect(await submitPassword("right", send)).toEqual({})
    expect(hasCookie()).toBe(true)
    expect(await signInQuietly(send)).toEqual({})
  })

  test("a wrong or empty password gives a message and no cookie", async () => {
    const { send, hasCookie } = server()
    expect(await submitPassword("wrong", send)).toBe("That password was not accepted.")
    expect(await submitPassword("", send)).toBe("Enter the OpenCode server password.")
    expect(hasCookie()).toBe(false)
  })

  test("when no cookie can be made the password stays in memory for this page load", async () => {
    expect(await submitPassword("right", server({ pairing: false }).send)).toEqual({ password: "right" })
    expect(await submitPassword("right", server({ cookieWorks: false }).send)).toEqual({ password: "right" })
  })

  test("a network failure is a refusal, never an exception", async () => {
    const down = (async () => {
      throw new TypeError("network")
    }) as unknown as typeof fetch
    expect(await hasSession(down)).toBe(false)
    expect(await passwordWorks("right", down)).toBe(false)
    expect(await exchangeForSession("right", down)).toBe(false)
  })
})
