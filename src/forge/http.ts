/**
 * The one way the board talks to a git host: plain HTTPS with a token, no CLI. A `ForgeApi` is bound to one host, and the token
 * it was given is only ever sent to that host.
 */

export type Kind = "github" | "gitlab"

/** What the host-specific code needs: GraphQL and REST, already pointed at the right host with the right credentials. */
export type ForgeApi = {
  /** POSTs a GraphQL query and returns the answer ({ data }). A GraphQL error is thrown. */
  graphql(query: string, variables: Record<string, unknown>): Promise<any>
  /** One REST call. `path` is relative to the host's API root and starts without a slash: `repos/o/r/pulls`. */
  rest(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<any>
}

type Fetch = typeof fetch

/** The host answered, but not with what was asked for. `status` is the HTTP status when there was one. */
export class ForgeError extends Error {
  constructor(
    message: string,
    readonly host: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "ForgeError"
  }
}

/** There is no token for the host, or the host refused the one there is. Someone has to sign in. */
export class NotSignedInError extends ForgeError {
  constructor(
    message: string,
    host: string,
    readonly rejected = false,
  ) {
    super(message, host, rejected ? 401 : undefined)
    this.name = "NotSignedInError"
  }
}

/** The API roots of a host. GitHub.com and GitHub Enterprise Cloud (`*.ghe.com`) have an `api.` host; a self-hosted one has `/api/v3`. */
export function endpoints(kind: Kind, host: string): { rest: string; graphql: string } {
  if (kind === "gitlab") return { rest: `https://${host}/api/v4`, graphql: `https://${host}/api/graphql` }
  if (host === "github.com") return { rest: "https://api.github.com", graphql: "https://api.github.com/graphql" }
  if (host.endsWith(".ghe.com")) return { rest: `https://api.${host}`, graphql: `https://api.${host}/graphql` }
  return { rest: `https://${host}/api/v3`, graphql: `https://${host}/api/graphql` }
}

export type HttpOptions = {
  kind: Kind
  host: string
  /** The token for this host, or undefined when there is none. Asked for on every request, so a sign-in takes effect at once. */
  token: () => Promise<string | undefined>
  /** Called when the host refuses the token, so a stored or imported one is not tried again until it changes. */
  rejected?: () => void
  /** What to tell a person who has to sign in. */
  hint?: string
  fetch?: Fetch
  timeoutMs?: number
}

const MAX_HOPS = 3
const REDIRECTS = new Set([301, 302, 307, 308])

const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text)

/** The words a host puts in an error body, whichever shape it uses. Never the request, so never the token. */
function reason(body: string): string {
  try {
    const json = JSON.parse(body)
    const text = json.message ?? json.error_description ?? json.error ?? json.errors
    const details = Array.isArray(json.errors) ? json.errors.map((e: unknown) => (typeof e === "string" ? e : ((e as { message?: string })?.message ?? ""))).filter(Boolean) : []
    if (typeof text === "string") return clip(details.length ? `${text} (${details.join("; ")})` : text)
    if (text) return clip(JSON.stringify(text))
  } catch {}
  return clip(body.trim())
}

export function createForgeApi(options: HttpOptions): ForgeApi {
  const { kind, host } = options
  const roots = endpoints(kind, host)
  const send = options.fetch ?? fetch
  const where = `${kind === "github" ? "GitHub" : "GitLab"} (${host})`

  const call = async (method: string, url: string, body?: unknown): Promise<{ status: number; text: string; headers: Headers }> => {
    const token = await options.token()
    if (!token) throw new NotSignedInError(`Not signed in to ${where}. ${options.hint ?? "Sign in to it first."}`, host)
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: kind === "github" ? "application/vnd.github+json" : "application/json",
      "user-agent": "opencode-the-board",
      ...(kind === "github" ? { "x-github-api-version": "2022-11-28" } : {}),
    }
    const payload = body === undefined ? undefined : JSON.stringify(body)
    if (payload !== undefined) headers["content-type"] = "application/json"
    let target = url
    for (let hop = 0; ; hop++) {
      // Redirects are followed by hand and only inside the host: the token must not travel anywhere else.
      const response = await send(target, { method, headers, body: payload, redirect: "manual", signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) })
      const next = REDIRECTS.has(response.status) ? response.headers.get("location") : null
      if (next && hop < MAX_HOPS) {
        const resolved = new URL(next, target)
        if (resolved.origin !== new URL(target).origin) throw new ForgeError(`${where} redirected to another host (${resolved.host}); the token was not sent there.`, host, response.status)
        target = resolved.href
        continue
      }
      return { status: response.status, text: await response.text(), headers: response.headers }
    }
  }

  const check = (method: string, what: string, answer: { status: number; text: string; headers: Headers }) => {
    if (answer.status === 401)
      throw (options.rejected?.(), new NotSignedInError(`${where} refused the token (401). ${options.hint ?? "Sign in again."}`, host, true))
    const limited = answer.headers.get("x-ratelimit-remaining") === "0" || answer.headers.get("retry-after") !== null || answer.status === 429
    if ((answer.status === 403 || answer.status === 429) && limited) {
      const reset = Number(answer.headers.get("x-ratelimit-reset"))
      const wait = answer.headers.get("retry-after")
      const when = reset ? ` until ${new Date(reset * 1000).toISOString().slice(11, 16)} UTC` : wait ? ` for ${wait}s` : ""
      throw new ForgeError(`${where} is rate limiting this token${when}.`, host, answer.status)
    }
    if (answer.status === 403) throw new ForgeError(`${where} answered 403 to ${method} ${what}: ${reason(answer.text)}. The token may lack the permission this needs.`, host, 403)
    if (answer.status === 404) throw new ForgeError(`${where} answered 404 to ${method} ${what}: not found, or the token has no access to it.`, host, 404)
    if (answer.status < 200 || answer.status >= 300) throw new ForgeError(`${where} answered ${answer.status} to ${method} ${what}: ${reason(answer.text)}`, host, answer.status)
  }

  const parse = (text: string) => {
    if (!text.trim()) return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new ForgeError(`${where} sent something that is not JSON: ${clip(text, 120)}`, host)
    }
  }

  return {
    async graphql(query, variables) {
      const answer = await call("POST", roots.graphql, { query, variables })
      check("POST", "graphql", answer)
      const json = parse(answer.text)
      if (Array.isArray(json.errors) && json.errors.length > 0) throw new ForgeError(`${where}: ${json.errors.map((e: { message?: string }) => e.message ?? "error").join("; ")}`, host)
      return json
    },
    async rest(method, path, body) {
      const answer = await call(method, `${roots.rest}/${path}`, body)
      check(method, path.replace(/\?.*$/, ""), answer)
      return parse(answer.text)
    },
  }
}
