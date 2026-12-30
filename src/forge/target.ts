import { remotePath } from "../github.js"

/**
 * Which repository a new pull request goes to, and which branch it comes from, worked out from a folder's git remotes.
 *
 * The target is the repository of the first remote in the order `gh` always used: "upstream", then "github", then "origin", then any
 * other. A fork's clone has `origin` = the fork and `upstream` = the repository the work is for, so the request goes to `upstream`.
 * The branch is taken from the remote it was pushed to: when that is not the target (a fork), the head is "owner:branch", which is
 * how GitHub names a branch of another repository. `repo` ("owner/name" on the host of a remote) overrides the target.
 */

export type Target = {
  host: string
  /** The repository the request is opened on: "owner/name", or "group/sub/name" on GitLab. */
  path: string
  /** The remote it came from, or undefined when `repo` named it. */
  remote?: string
}

export type TargetInput = {
  /** Remote name -> its url. */
  remotes: Record<string, string>
  /** The branch the request comes from (the folder's current branch, or the `head` that was asked for). */
  branch: string | undefined
  /** The remote the branch tracks (branch.<name>.remote), when it has one. */
  tracking?: string
  /** The remotes that have a remote-tracking branch of that name (refs/remotes/<remote>/<branch>). */
  pushedTo?: string[]
  /** "owner/name": open the request on this repository instead. The host is the one of the preferred remote. */
  repo?: string
}

const ORDER = ["upstream", "github", "origin"]

/** The remote names in the order they are tried. */
export const remoteOrder = (names: string[]) => [...ORDER.filter((n) => names.includes(n)), ...names.filter((n) => !ORDER.includes(n)).toSorted()]

const place = (remotes: Record<string, string>, name: string) => (remotes[name] !== undefined ? remotePath(remotes[name]) : undefined)

export function chooseTarget(input: TargetInput): { target: Target; head: { branch: string; owner?: string } | undefined; notes: string[] } {
  const names = remoteOrder(Object.keys(input.remotes)).filter((name) => place(input.remotes, name))
  const first = names[0]
  if (!first) throw new Error(`No git remote of this folder points at a repository (${Object.keys(input.remotes).join(", ") || "it has none"}). Add one, or pass \`repo\`.`)
  const notes: string[] = []
  let target: Target
  if (input.repo?.trim()) {
    const repo = input.repo.trim().replace(/^\/+|\/+$/g, "").replace(/\.git$/, "")
    if (!/^[^/\s]+(\/[^/\s]+)+$/.test(repo)) throw new Error(`\`repo\` must look like "owner/name", got "${input.repo}".`)
    target = { host: place(input.remotes, first)!.host, path: repo }
  } else {
    const at = place(input.remotes, first)!
    target = { host: at.host, path: at.path, remote: first }
    if (names.length > 1) notes.push(`Opened on ${at.path} (remote "${first}"); other remotes: ${names.slice(1).join(", ")}.`)
  }
  if (!input.branch) return { target, head: undefined, notes }
  // Where the branch is: the remote it tracks, else a remote that has it. Several: the target's own remote wins, then the preferred order.
  const holders = [...(input.tracking ? [input.tracking] : []), ...(input.pushedTo ?? [])].filter((name, i, all) => all.indexOf(name) === i && place(input.remotes, name))
  const sameAsTarget = holders.find((name) => place(input.remotes, name)!.path.toLowerCase() === target.path.toLowerCase() && place(input.remotes, name)!.host === target.host)
  const holder = sameAsTarget ?? holders[0]
  if (!holder || sameAsTarget) return { target, head: { branch: input.branch }, notes }
  const source = place(input.remotes, holder)!
  if (source.host !== target.host) throw new Error(`The branch "${input.branch}" is on ${source.host}, and the request is for ${target.host}: a request cannot cross hosts.`)
  notes.push(`The branch is on "${holder}" (${source.path}), not on ${target.path}, so the request comes from ${source.path.split("/")[0]}:${input.branch}.`)
  return { target, head: { branch: input.branch, owner: source.path.split("/")[0] }, notes }
}
