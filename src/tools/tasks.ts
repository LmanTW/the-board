import { normalizeTaskId, TASK_STATUSES, TASK_STATUS_IDS, type Task, type TaskStatusID } from "../tasks.js"
import { requireCapital, text, type Editor, type Services } from "./context.js"

const taskStatusHelp = TASK_STATUSES.map((t) => `- ${t.id}: ${t.description}`).join("\n")

export type TreeOptions = {
  /** Agent name by session id. */
  owners?: Record<string, string>
  /** The session asking: its tasks are marked "(you)". */
  me?: string
  compact?: boolean
}

export const renderTree = (
  all: Task[],
  prs: { task: string; pr: number | null; url: string; state: string }[],
  { owners = {}, me, compact = false }: TreeOptions = {},
) => {
  const lines: string[] = []
  const owner = (task: Task) => {
    const name = task.sessionID ? owners[task.sessionID] : undefined
    if (task.sessionID && task.sessionID === me) return ` · ${name ?? "you"} (you)`
    return name ? ` · ${name}` : ""
  }
  const walk = (parent: string | null, indent: string) => {
    for (const task of all.filter((t) => t.parent === parent)) {
      const done = compact && task.status === "completed"
      const attached = prs.filter((p) => p.task === task.id).map((p) => `#${p.pr ?? p.url}`)
      lines.push(
        `${indent}${task.id} [${task.archived ? "archived" : task.status}] ${task.title}${!done && task.note ? ` — ${task.note}` : ""}${attached.length ? ` (PRs: ${attached.join(", ")})` : ""}${owner(task)}`,
      )
      if (!done) walk(task.id, `${indent}  `)
    }
  }
  walk(null, "")
  return lines.join("\n")
}

export function registerTaskTools(editor: Editor, { tasks, store, notify, names, sessionInfo }: Services) {
  // The agent's own name, given out on first use like the session title is.
  const nameOf = async (sessionID: string) => {
    const info = await sessionInfo(sessionID).catch(() => undefined)
    if ((info as { parentID?: string } | undefined)?.parentID) return undefined
    return (await names.all())[sessionID] ?? (await names.assign(sessionID, async () => true))
  }

  editor.add({
    name: "task_update",
    options: { codemode: false },
    description: [
      "Create or update a task on this project's roadmap. The roadmap is a tree of the work in progress: a task can have",
      "subtasks, and every PR on the board belongs to a task. Create the task before you open its PR, and call this",
      "again whenever its status changes. The id identifies the task; pick a short stable one such as `zenoh-links`.",
      "Keep the title short: 2 to 5 words, at most 40 characters, because the roadmap shows it on a single line that does not wrap. Put detail in the note, not the title.",
      "When a task is finished, set its status to completed once its PRs are merged: a completed task stays on the roadmap as a record.",
      "",
      "Statuses:",
      taskStatusHelp,
    ].join("\n"),
    input: {
      type: "object",
      properties: {
        id: { type: "string", description: "Short stable id: lowercase letters, digits, '-', '_' or '.'." },
        title: {
          type: "string",
          description: "What the task is: 2 to 5 words, at most 40 characters, never a sentence. Must start with a capital letter.",
        },
        status: { enum: [...TASK_STATUS_IDS] },
        parent: {
          type: "string",
          description: "Id of the parent task, which must exist. Leave it out to keep the current parent; send an empty string to make this a top-level task.",
        },
        note: {
          type: "string",
          description: "Optional short description. Leave it out to keep the current note; send an empty string to clear it.",
        },
      },
      required: ["id", "title", "status"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      requireCapital("title", (input as { title: string }).title)
      const { task, created } = await tasks.upsert(
        input as { id: string; title: string; status: TaskStatusID; parent?: string; note?: string },
        context.sessionID,
      )
      notify()
      const label = TASK_STATUSES.find((s) => s.id === task.status)?.label ?? task.status
      const long = task.title.length > 40 ? ` The title is ${task.title.length} characters: shorten it to at most 40 and move the detail to the note.` : ""
      return text(`${created ? "Created" : "Updated"} task "${task.id}": now "${label}"${task.parent ? `, under "${task.parent}"` : ""}.${long}`)
    },
  })

  editor.add({
    name: "task_list",
    options: { codemode: false },
    description: [
      "Show the whole roadmap of this project: every task from every agent as a tree, with its status, its note, the PRs attached to it and the agent that owns it.",
      "The first line tells you your own name, and your own tasks are marked \"(you)\", so you can tell which task is yours and which belong to other agents.",
      "Each line starts with the task's id, which only the task tools take; the title follows it. When you tell the human which task you are working on, say its title, never its id.",
      "Do not change another agent's task unless the human asks you to: work on your own, and add subtasks under it.",
      "By default finished tasks that were archived are left out; pass `archived: true` to include them, or `mine: true` to show only your own tasks.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        mine: { type: "boolean", description: "Only your own tasks (and the tasks above them, so the tree stays readable). Default false." },
        archived: { type: "boolean", description: "Include archived tasks. Default false." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { mine?: boolean; archived?: boolean }
      const me = await nameOf(context.sessionID)
      const owners = await names.all()
      const everything = (await tasks.list()).filter((t) => args.archived === true || !t.archived)
      const keep = new Set<string>()
      if (args.mine === true) {
        for (const task of everything.filter((t) => t.sessionID === context.sessionID))
          for (let up: Task | undefined = task; up && !keep.has(up.id); up = everything.find((t) => t.id === up!.parent)) keep.add(up.id)
      }
      const shown = args.mine === true ? everything.filter((t) => keep.has(t.id)) : everything
      const who = me ? `You are ${me}. Tasks marked (you) are yours; the others belong to the agent named after the dot.` : "You are a subagent, so you have no name of your own."
      if (shown.length === 0) return text(`${who}\n\n${args.mine === true ? "You have no task on the roadmap yet." : "No active task."}`)
      return text(`${who}\n\n${renderTree(shown, await store.list(), { owners, me: context.sessionID })}`)
    },
  })

  editor.add({
    name: "task_remove",
    options: { codemode: false },
    description:
      "Remove a task from the roadmap. Agents must not call it unless the work itself changed (a task was created by mistake, dropped or replaced) or the user asked for it. Never use it for a finished task: mark that completed with task_update. A task can be removed when it has no subtasks, or when every subtask below it is completed: its completed subtasks are removed with it. It fails while any subtask is not completed, or while the task or a subtask still has a PR on the board.",
    input: {
      type: "object",
      properties: { id: { type: "string", description: "Id of the task." } },
      required: ["id"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const id = normalizeTaskId((input as { id: string }).id)
      const family = new Set([id, ...(await tasks.descendants(id)).map((t) => t.id)])
      const attached = (await store.list()).filter((e) => family.has(e.task))
      if (attached.length)
        throw new Error(`task "${id}" or one of its subtasks still has ${attached.length} PR${attached.length === 1 ? "" : "s"} on the board (${attached.map((e) => (e.pr ? `#${e.pr}` : e.url)).join(", ")}): a PR leaves the board when pr_status sees it merged or closed, so finish it first.`)
      const removed = await tasks.remove(id)
      notify()
      if (!removed) return text(`No task "${id}" on the roadmap.`)
      const sub = removed.removedSubtasks.length
      return text(`Removed task "${removed.task.id}" from the roadmap${sub ? `, with its ${sub} completed subtask${sub === 1 ? "" : "s"}` : ""}.`)
    },
  })
}
