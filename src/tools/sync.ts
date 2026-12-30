import { boardState, parsePr, prInfo } from "../forge.js"
import type { StateID } from "../states.js"
import { normalizeTaskId } from "../tasks.js"
import type { Services } from "./context.js"

export type SyncPr = ReturnType<typeof createSyncPr>

export const untracked = (tracked: boolean) =>
  tracked ? "" : "\n\nThis PR is not on the board yet. Call pr_status with its task id to add it."

export type Synced = {
  info: Awaited<ReturnType<typeof prInfo>>
  state: StateID | undefined
  tracked: boolean
  /** What the board changed on the roadmap by itself, worded for the agent. */
  auto?: string
}

export const withAuto = (text: string, synced: { auto?: string }) => (synced.auto ? `${text}\n\n${synced.auto}` : text)

export function createSyncPr({ store, tasks, notify, forge }: Pick<Services, "store" | "tasks" | "notify" | "forge">) {
  return async (
    url: string,
    sessionID: string,
    opts: { task?: string; state?: StateID; note?: string; optional?: boolean } = {},
  ): Promise<Synced> => {
    const ref = parsePr(url)
    const info = await prInfo(forge, ref.url)
    if (info.state !== "OPEN") {
      const gone = (await store.list()).find((e) => e.url === ref.url)
      await store.remove(ref.url)
      let auto: string | undefined
      if (gone && info.state === "MERGED") {
        const others = (await store.list()).filter((e) => e.task === gone.task).length
        const done = await tasks.finish(gone.task, others)
        if (done) auto = `The board marked task "${done.id}" completed: its last PR was merged and its subtasks are done. If more work remains, set it back with task_update.`
      }
      notify()
      return { info, state: undefined, tracked: false, auto }
    }
    const existing = (await store.list()).find((e) => e.url === ref.url)
    const taskId = opts.task ? normalizeTaskId(opts.task) : existing?.task
    if (!taskId) {
      if (opts.optional) return { info, state: boardState(info) ?? "waiting_review", tracked: false }
      throw new Error(`PR #${ref.number} is not on the board yet: pass the id of its task as \`task\`.`)
    }
    if (!(await tasks.get(taskId))) throw new Error(`unknown task "${taskId}": create it with task_update first, then call again.`)
    const state = opts.state ?? (existing?.state === "waiting_human" ? "waiting_human" : boardState(info) ?? "waiting_review")
    const { created } = await store.update({ url: ref.url, task: taskId, title: info.title, state, note: opts.note }, sessionID)
    // A task with an open PR is in review. Only when the PR first arrives, so a later "working" of the agent is not undone.
    const moved = created ? await tasks.setStatus(taskId, "in_review", ["working", "pending"]) : undefined
    notify()
    return {
      info,
      state,
      tracked: true,
      auto: moved ? `The board set task "${moved.id}" to in_review because it now has an open PR.` : undefined,
    }
  }
}
