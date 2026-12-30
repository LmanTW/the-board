import type { PublicAccount } from "../forge/accounts.js"
import type { Kind } from "../forge/http.js"

/**
 * What the project switcher shows at the right of a project: the account the project signs in to its git host with. The server works
 * it out from the project's git remote, the account pinned to the project and the host's default (see forge/project-accounts.ts).
 */
export type ProjectAccountRow = {
  directory: string
  /** The host of the project's git remote, or null when it has none. */
  host: string | null
  kind: Kind | null
  /** The login of the account in use. "" for a token from an environment variable, whose owner is not known yet. */
  login: string | null
  /** account: one is in use. none: the host has no account yet. no-remote: the folder has no git remote, so nothing to sign in to. */
  state: "account" | "none" | "no-remote"
}

/** The account of the project the board shows, with the accounts it could use instead. No tokens. */
export type ProjectAccount = {
  host: string | null
  kind: Kind | null
  login: string | null
  state: ProjectAccountRow["state"]
  /** The accounts on the project's host, the one in use marked by `pinned` or `default` (see usedHere). */
  choices: PublicAccount[]
}

export const NO_ACCOUNT: ProjectAccount = { host: null, kind: null, login: null, state: "no-remote", choices: [] }

const MAIN_HOST: Record<Kind, string> = { github: "github.com", gitlab: "gitlab.com" }

/** The text at the right of the project's row: short, because the row also has the project's name and path. */
export function projectAccountLabel(row: ProjectAccountRow | undefined): string | undefined {
  if (!row || row.state === "no-remote") return undefined
  if (row.state === "none") return "no account"
  const who = row.login || "env token"
  // The host only when it is not the main one of its platform: "alma" on github.com, "alma · code.corp.com" on a self-hosted GitLab.
  return row.host && row.kind && row.host !== MAIN_HOST[row.kind] ? `${who} · ${row.host}` : who
}
