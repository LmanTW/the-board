// Sign-in for the board page when OpenCode's own server serves it (the-board/src/web/serve-hook.ts).
//
// The page is public (it holds code, no data); everything it reads goes through OpenCode's API, which checks
// credentials. A browser that is already signed in to OpenCode sends its session cookie and needs nothing more.
// Otherwise the page asks for the server password once and trades it the way `opencode pair` does (POST /api/pair,
// then GET /auth/connect/<code>), so the password is not kept. The session cookie it sets is HttpOnly, so it is the first choice.
// Where the browser ends up with no cookie (a tunnel that rewrites the Host header, or a server that only gives tokens) the page asks for
// a token and keeps it in local storage, to sign in with after a reload. If the exchange is refused the password stays in memory for
// this page load only.

export interface SignInResult {
  /** Set when there is no session cookie: the page sends this token or password itself. */
  password?: string
}

type Fetch = typeof fetch

type TokenStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

const TOKEN_KEY = "the-board.token"

// Reading `localStorage` throws where the browser blocks site data.
const browserStorage = (): TokenStore | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

const basic = (password: string) => {
  const bytes = new TextEncoder().encode(`opencode:${password}`)
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return `Basic ${btoa(text)}`
}

/** True when the server accepts the credentials the browser sends by itself (the session cookie). */
export async function hasSession(send: Fetch = fetch) {
  const response = await send("/api/info", { credentials: "same-origin" }).catch(() => undefined)
  return response?.status === 200
}

/** True when the server accepts the password. */
export async function passwordWorks(password: string, send: Fetch = fetch) {
  const response = await send("/api/info", { headers: { authorization: basic(password) }, credentials: "omit" }).catch(() => undefined)
  return response?.status === 200
}

async function pairCode(password: string, send: Fetch) {
  const pair = await send("/api/pair", {
    method: "POST",
    headers: { authorization: basic(password), "content-type": "application/json" },
    body: "{}",
    credentials: "omit",
  })
  if (!pair.ok) return undefined
  const body = (await pair.json()) as { code?: string; data?: { code?: string } }
  return body.code ?? body.data?.code
}

const connect = (code: string, accept: string, send: Fetch) =>
  send(`/auth/connect/${encodeURIComponent(code)}`, {
    headers: { accept },
    redirect: "manual",
    credentials: "same-origin",
  })

const tokenOf = async (response: Response) => {
  if (!response.ok) return undefined
  const body = (await response.json().catch(() => undefined)) as { token?: string; data?: { token?: string } } | undefined
  return body?.token ?? body?.data?.token
}

/**
 * Trades a good password for a session cookie, or, when the server gives none, for a token. Resolves to what the page signs in with
 * ({} for the cookie, { password: token } for a token), or undefined when the server gave neither.
 *
 * The cookie comes first: it is HttpOnly, so no script on the page can read it, and the browser ends it with the session. A token has
 * to be kept where the page can read it, so it is only for a server that cannot set a cookie, or a connection that loses it (a tunnel
 * that rewrites the Host header makes the browser refuse the cookie). Asked for a page (Accept: text/html), the connect link answers
 * with a redirect and a Set-Cookie header; the redirect is not followed. A server that answers with a token instead is asked once more
 * for JSON, because a code works once.
 */
export async function exchangeForSession(password: string, send: Fetch = fetch): Promise<SignInResult | undefined> {
  try {
    const code = await pairCode(password, send)
    if (!code) return undefined
    const first = await connect(code, "text/html", send)
    if (await hasSession(send)) return {}
    // Some servers answer the page request with the token itself.
    const given = await tokenOf(first)
    if (given) return (await passwordWorks(given, send)) ? { password: given } : undefined
    const next = await pairCode(password, send)
    if (!next) return undefined
    const token = await tokenOf(await connect(next, "application/json", send))
    return token && (await passwordWorks(token, send)) ? { password: token } : undefined
  } catch {
    return undefined
  }
}

/** Signs in without any form when the cookie is already there, or with a stored token. */
export async function signInQuietly(send: Fetch = fetch, storage = browserStorage()): Promise<SignInResult | undefined> {
  if (await hasSession(send)) return {}
  const token = storage?.getItem(TOKEN_KEY)
  if (!token) return undefined
  if (await passwordWorks(token, send)) return { password: token }
  storage?.removeItem(TOKEN_KEY)
  return undefined
}

/** One password check: returns an error message, or the result when the password is accepted. */
export async function submitPassword(
  password: string,
  send: Fetch = fetch,
  storage = browserStorage(),
): Promise<SignInResult | string> {
  if (!password) return "Enter the OpenCode server password."
  if (!(await passwordWorks(password, send))) return "That password was not accepted."
  const result = await exchangeForSession(password, send)
  if (!result) return { password }
  try {
    // A cookie makes a kept token needless, and an old one should not outlive it.
    if (result.password) storage?.setItem(TOKEN_KEY, result.password)
    else storage?.removeItem(TOKEN_KEY)
  } catch {}
  return result
}

const STYLE = `
  :root{--bs-bg:#0a0a0a;--bs-text:#eeeeee;--bs-panel:#141414;--bs-border:#484848;--bs-muted:#808080;--bs-accent:#fab283;--bs-on-accent:#0a0a0a;--bs-error:#e06c75}
  @media (prefers-color-scheme:light){:root{--bs-bg:#fafafa;--bs-text:#1a1a1a;--bs-panel:#ffffff;--bs-border:#b0b0b0;--bs-muted:#6b6b6b;--bs-accent:#b45309;--bs-on-accent:#ffffff;--bs-error:#c62828}}
  .board-signin{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:var(--bs-bg);color:var(--bs-text);font:14px/1.4 ui-monospace,Menlo,Consolas,monospace;z-index:10}
  .board-signin form{width:min(92vw,360px);border:1px solid var(--bs-border);border-radius:8px;padding:22px;background:var(--bs-panel)}
  .board-signin h1{margin:0 0 4px;font-size:16px;color:var(--bs-accent)}
  .board-signin p{margin:0 0 14px;color:var(--bs-muted);font-size:12px}
  .board-signin input{box-sizing:border-box;width:100%;padding:9px;background:var(--bs-bg);color:var(--bs-text);border:1px solid var(--bs-border);border-radius:4px;font:inherit}
  .board-signin input:focus{outline:none;border-color:var(--bs-accent)}
  .board-signin button{margin-top:14px;width:100%;padding:9px;background:var(--bs-accent);color:var(--bs-on-accent);border:0;border-radius:4px;font:inherit;cursor:pointer}
  .board-signin .error{margin:12px 0 0;color:var(--bs-error);font-size:12px}
`

/** Shows the password form over the page until the password is accepted. */
export function askForPassword(send: Fetch = fetch): Promise<SignInResult> {
  return new Promise((resolve) => {
    const style = document.createElement("style")
    style.textContent = STYLE
    const overlay = document.createElement("div")
    overlay.className = "board-signin"
    const form = document.createElement("form")
    form.autocomplete = "on"
    const title = document.createElement("h1")
    title.textContent = "The board"
    const hint = document.createElement("p")
    hint.textContent = "Sign in with the OpenCode server password."
    const input = document.createElement("input")
    input.id = "password"
    input.name = "password"
    input.type = "password"
    input.autocomplete = "current-password"
    input.setAttribute("aria-label", "Password")
    const button = document.createElement("button")
    button.type = "submit"
    button.textContent = "Sign in"
    const error = document.createElement("div")
    error.className = "error"
    error.setAttribute("role", "alert")
    form.append(title, hint, input, button, error)
    overlay.append(form)
    document.head.append(style)
    document.body.append(overlay)
    input.focus()
    form.addEventListener("submit", async (event) => {
      event.preventDefault()
      button.disabled = true
      error.textContent = ""
      const outcome = await submitPassword(input.value, send)
      button.disabled = false
      if (typeof outcome === "string") {
        error.textContent = outcome
        input.select()
        return
      }
      overlay.remove()
      style.remove()
      resolve(outcome)
    })
  })
}
