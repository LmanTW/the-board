import { describe, expect, test } from "bun:test"
import { sessionUrl } from "../src/web/session-url.js"

describe("sessionUrl", () => {
  test("matches the address OpenCode's web app uses (checked against the running app)", () => {
    // The app opened this exact path for a session on http://127.0.0.1:8150.
    expect(sessionUrl("http://127.0.0.1:8150", "ses_dce6bcccfffeTTeY6d0wk0u8Q1")).toBe(
      "http://127.0.0.1:8150/server/aHR0cDovLzEyNy4wLjAuMTo4MTUw/session/ses_dce6bcccfffeTTeY6d0wk0u8Q1",
    )
  })

  test("the key is base64url: no +, / or padding", () => {
    for (const origin of ["https://opencode.lmantw.me", "https://a.example:8443", "http://[::1]:4096", "https://例え.example"]) {
      const key = sessionUrl(origin, "ses_1").split("/server/")[1]!.split("/")[0]!
      expect(key).toMatch(/^[A-Za-z0-9_-]+$/)
      const back = new TextDecoder().decode(Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))
      expect(back).toBe(origin)
    }
  })

  test("a trailing slash on the origin changes nothing", () => {
    expect(sessionUrl("https://opencode.lmantw.me/", "ses_1")).toBe(sessionUrl("https://opencode.lmantw.me", "ses_1"))
  })

  test("the session id is escaped", () => {
    expect(sessionUrl("http://x", "a/b c")).toEndWith("/session/a%2Fb%20c")
  })
})
