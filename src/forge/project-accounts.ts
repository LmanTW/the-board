import { forgeOf, remoteHost } from "../forge.js"
import type { ProjectAccountRow } from "../view/project-accounts.js"
import type { AccountStore } from "./accounts.js"

/**
 * For each project, the account it signs in to its git host with. The host comes from the folder's git remote, the platform from the
 * host (see forgeOf), and the account from the store: the one pinned to the project, else the host's default. Only logins and host
 * names come out of here, never a token.
 */
export async function accountsForProjects(input: {
  accounts: Pick<AccountStore, "resolve">
  projects: ReadonlyArray<{ id: string; directory: string }>
  /** The URL of the folder's origin remote, or undefined when it has none. */
  originOf: (directory: string) => Promise<string | undefined>
  gitlabHosts?: string[]
}): Promise<ProjectAccountRow[]> {
  return Promise.all(
    input.projects.map(async (project): Promise<ProjectAccountRow> => {
      const host = remoteHost((await input.originOf(project.directory).catch(() => undefined)) ?? "") ?? null
      if (!host) return { directory: project.directory, host: null, kind: null, login: null, state: "no-remote" }
      const kind = forgeOf(host, input.gitlabHosts)
      const account = input.accounts.resolve(project.id || undefined, host, kind)
      return account
        ? { directory: project.directory, host, kind, login: account.login, state: "account" }
        : { directory: project.directory, host, kind, login: null, state: "none" }
    }),
  )
}

/** Remembers each folder's remote for a minute: the switcher asks for every project each time it opens, and a remote rarely changes. */
export function cachedOrigins(read: (directory: string) => Promise<string | undefined>, ttlMs = 60_000, now: () => number = Date.now) {
  const kept = new Map<string, { at: number; value: Promise<string | undefined> }>()
  return (directory: string) => {
    const hit = kept.get(directory)
    if (hit && now() - hit.at < ttlMs) return hit.value
    const value = read(directory)
    kept.set(directory, { at: now(), value })
    return value
  }
}
