import { boardState, parsePr, prInfo } from "../github.js"
import type { StateID } from "../states.js"
import { normalizeTaskId } from "../tasks.js"
import type { Services } from "./context.js"

export type SyncPr = ReturnType<typeof createSyncPr>

export const untracked = (tracked: boolean) =>
  tracked ? "" : "\n\nThis PR is not on the board yet. Call pr_status with its task id to add it."

export function createSyncPr({ store, tasks, notify }: Pick<Services, "store" | "tasks" | "notify">) {
  return async (
    url: string,
    sessionID: string,
    opts: { task?: string; state?: StateID; note?: string; optional?: boolean } = {},
  ) => {
    const ref = parsePr(url)
    const info = await prInfo(ref.url)
    if (info.state !== "OPEN") {
      await store.remove(ref.url)
      notify()
      return { info, state: undefined, tracked: false }
    }
    const existing = (await store.list()).find((e) => e.url === ref.url)
    const taskId = opts.task ? normalizeTaskId(opts.task) : existing?.task
    if (!taskId) {
      if (opts.optional) return { info, state: boardState(info) ?? "waiting_review", tracked: false }
      throw new Error(`PR #${ref.number} is not on the board yet: pass the id of its task as \`task\`.`)
    }
    if (!(await tasks.get(taskId))) throw new Error(`unknown task "${taskId}": create it with task_update first, then call again.`)
    const state = opts.state ?? (existing?.state === "waiting_human" ? "waiting_human" : boardState(info) ?? "waiting_review")
    await store.update({ url: ref.url, task: taskId, title: info.title, state, note: opts.note }, sessionID)
    notify()
    return { info, state, tracked: true }
  }
}
