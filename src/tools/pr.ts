import { commentOnPr, closePr, conversations, createPr, describe, editPr, parsePr, replyToThread, viewPr } from "../github.js"
import { STATES, STATE_IDS, type StateID } from "../states.js"
import { normalizeTaskId } from "../tasks.js"
import type { WatchKind } from "../watch.js"
import { text, urlProperty, type Editor, type Services } from "./context.js"
import { untracked, withAuto, type SyncPr } from "./sync.js"
import { REVIEW_REQUEST, reviewRequestProblem, type StartWatch } from "./watcher.js"

const stateHelp = STATES.map((s) => `- ${s.id}: ${s.description}`).join("\n")

export function registerPrTools(editor: Editor, { ctx, tasks, sessionInfo, options }: Services, syncPr: SyncPr, startWatch: StartWatch) {
  const reviewRequest = options.reviewRequest === undefined ? REVIEW_REQUEST : options.reviewRequest
  const asksForReview = typeof reviewRequest === "string" && reviewRequest.trim() !== ""
  editor.add({
    name: "pr_create",
    options: { codemode: false },
    description: [
      "Open a pull request with gh and put it on this project's board. Use this instead of `gh pr create`.",
      "Push the branch first. Every PR belongs to a task: create the task with task_update first and pass its id.",
      "The board reads the PR's title and state from GitHub itself and keeps them in sync through pr_status and pr_watch: you do not report them.",
      "Give `note` a short description for the board (one or two sentences: what the PR does, or what you are waiting on); it stays empty otherwise.",
      asksForReview
        ? `The review cycle starts by itself: when the PR has no merge conflicts, this tool comments "${reviewRequest}" and starts the review watcher, so you do not.`
        : "When the PR has no merge conflicts, this tool starts the review watcher by itself, so you do not.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        title: { type: "string", description: "PR title. Follow the naming convention of this repository." },
        body: { type: "string", description: "PR description. Markdown allowed." },
        task: { type: "string", description: "Id of the task this PR belongs to." },
        base: { type: "string", description: "Base branch. Defaults to the repository's default branch." },
        head: { type: "string", description: "Head branch. Defaults to the current branch." },
        draft: { type: "boolean", description: "Open it as a draft. Default false." },
        note: {
          type: "string",
          description: "Short description shown on the board: one or two sentences saying what the PR does or what you are waiting on. Not the PR body.",
        },
      },
      required: ["title", "body", "task", "note"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { title: string; body: string; task: string; base?: string; head?: string; draft?: boolean; note: string }
      const taskId = normalizeTaskId(args.task)
      if (!(await tasks.get(taskId))) throw new Error(`unknown task "${taskId}": create it with task_update first, then call pr_create again.`)
      const session = await sessionInfo(context.sessionID)
      const url = await createPr(args, session?.directory ?? ctx.location.directory)
      const opened = await syncPr(url, context.sessionID, { task: taskId, note: args.note })
      const { info, state } = opened
      const lines = [`Opened ${describe(info, state)}`, ""]
      if (opened.auto) lines.push(opened.auto, "")
      if (info.mergeable === "CONFLICTING") {
        lines.push("The PR has merge conflicts, so the review cycle was not started. Resolve them, push, and check with pr_status; the review starts once it is conflict-free.")
        return text(lines.join("\n"))
      }
      if (asksForReview) {
        try {
          await commentOnPr(url, reviewRequest as string)
          lines.push("Posted the review request on the PR.")
        } catch (error) {
          lines.push(`Could not post the review request (${error instanceof Error ? error.message : String(error)}): post it yourself with pr_comment.`)
        }
      }
      const watch = await startWatch(url, "review", context.sessionID).catch(() => undefined)
      lines.push(
        watch?.status === "started"
          ? `Watching review as ${watch.id}; its result arrives as a new message. Nothing more to start now: carry on with other work, or end your turn.`
          : 'The review watcher could not be started: call pr_watch with watch "review".',
      )
      return text(lines.join("\n"))
    },
  })

  editor.add({
    name: "pr_view",
    options: { codemode: false },
    description: [
      "Read a pull request from GitHub: title, description, state, author, branches, labels, assignees, requested reviewers, latest reviews, size and dates.",
      "Pass `files` to also list the changed files. Use this instead of `gh pr view`.",
      "It only reads: to see CI results and the board state call pr_status, and for review threads and comments call pr_conversations.",
    ].join(" "),
    input: {
      type: "object",
      properties: { url: urlProperty, files: { type: "boolean", description: "Also list the changed files. Default false." } },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const args = input as { url: string; files?: boolean }
      return text(await viewPr(args.url, args.files === true))
    },
  })

  editor.add({
    name: "pr_status",
    options: { codemode: false },
    description: [
      "Read a pull request from GitHub and update its row on the board: CI results, review decision, merge conflicts and whether it is open.",
      "A merged or closed PR is removed from the board. Call it after you push to a PR and whenever you want to know where it stands.",
      "The title and the state come from the PR itself: you never write them. The short description (`note`) stays as it is unless you pass a new one.",
      "Pass `state` only for what GitHub cannot tell: waiting_human when you need a human (see board_ask), blocked, working or verifying.",
      "The next sync from GitHub replaces that state, except waiting_human, which stays until you set another.",
      "",
      "States:",
      stateHelp,
    ].join("\n"),
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        state: { enum: [...STATE_IDS], description: "Override the board state. Leave it out to take the state from GitHub." },
        note: {
          type: "string",
          description: "Short description shown on the board: one or two sentences saying what the PR does or what you are waiting on. Leave it out to keep the current one; send an empty string to clear it.",
        },
        task: { type: "string", description: "Id of the task, only needed for a PR that is not on the board yet." },
      },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; state?: StateID; note?: string; task?: string }
      const synced = await syncPr(args.url, context.sessionID, args)
      return text(withAuto(describe(synced.info, synced.state), synced))
    },
  })

  editor.add({
    name: "pr_comment",
    options: { codemode: false },
    description:
      "Post a comment on a pull request with gh. Use this instead of `gh pr comment`. For a reply inside a review thread use pr_reply. To ask Claude for a review (or for another one after you pushed fixes), the comment must START with \"@claude review\", for example \"@claude review again: the queue comments are fixed\": Claude ignores a comment that begins with anything else.",
    input: {
      type: "object",
      properties: { url: urlProperty, body: { type: "string", description: "Comment text. Markdown allowed." } },
      required: ["url", "body"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; body: string }
      const problem = reviewRequestProblem(args.body)
      if (problem) throw new Error(problem)
      const link = await commentOnPr(args.url, args.body)
      const synced = await syncPr(args.url, context.sessionID, { optional: true })
      return text(withAuto([`Commented: ${link}`, "", describe(synced.info, synced.state)].join("\n") + untracked(synced.tracked), synced))
    },
  })

  editor.add({
    name: "pr_edit",
    options: { codemode: false },
    description: [
      "Change the title and/or the description (body) of a pull request with gh. Use this instead of `gh pr edit`.",
      "Pass `title`, `body` or both; what you leave out stays as it is. The description is overwritten as a whole, so pass the complete new text.",
      "The board shows the new title right away. Follow the naming convention of the repository.",
      "The description is not the board's short `note`: that one is set with pr_status.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        title: { type: "string", description: "New PR title, on a single line." },
        body: { type: "string", description: "The complete new PR description. Markdown allowed." },
      },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; title?: string; body?: string }
      await editPr(args.url, args)
      const { info, state, tracked } = await syncPr(args.url, context.sessionID, { optional: true })
      const changed = [args.title !== undefined ? `title to "${info.title}"` : "", args.body !== undefined ? "description" : ""]
        .filter(Boolean)
        .join(" and ")
      return text([`Updated the ${changed} of PR #${info.number}.`, "", describe(info, state)].join("\n") + untracked(tracked))
    },
  })

  editor.add({
    name: "pr_close",
    options: { codemode: false },
    description: "Close a pull request without merging it, with gh. Use this instead of `gh pr close`. A closed PR leaves the board. Pass `comment` to say why.",
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        comment: { type: "string", description: "Optional comment to post when closing, for example why it is closed." },
      },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; comment?: string }
      await closePr(args.url, args.comment)
      const synced = await syncPr(args.url, context.sessionID, { optional: true })
      return text(withAuto(`Closed PR #${synced.info.number} (${synced.info.state}). It is no longer on the board.`, synced))
    },
  })

  editor.add({
    name: "pr_conversations",
    options: { codemode: false },
    description: [
      "List the conversations on a pull request: review threads (with their ids, files and every comment), reviews and plain comments.",
      "By default only unresolved threads are listed. Answer a thread with pr_reply, using the thread id shown here.",
    ].join(" "),
    input: {
      type: "object",
      properties: { url: urlProperty, all: { type: "boolean", description: "Include resolved threads. Default false." } },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; all?: boolean }
      const listing = await conversations(args.url, args.all === true)
      const { info, state, tracked } = await syncPr(args.url, context.sessionID, { optional: true })
      return text([describe(info, state), "", listing].join("\n") + untracked(tracked))
    },
  })

  editor.add({
    name: "pr_reply",
    options: { codemode: false },
    description: "Reply to a review thread on a pull request, optionally resolving it. Get the thread id from pr_conversations.",
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        thread: { type: "string", description: "Review thread id from pr_conversations." },
        body: { type: "string", description: "Reply text. Markdown allowed." },
        resolve: { type: "boolean", description: "Resolve the thread after replying. Default false." },
      },
      required: ["url", "thread", "body"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; thread: string; body: string; resolve?: boolean }
      // A reply in a thread cannot start a review: Claude reads comments on the PR, not replies. Ask with pr_comment.
      if (/(^|[^\w@/])@claude(?![\w-])/i.test(args.body))
        throw new Error('Do not ask Claude for a review in a thread reply: Claude does not act on it. Answer the thread without "@claude", then ask for the review with pr_comment, starting the comment with "@claude review".')
      const reply = await replyToThread(args.url, args.thread, args.body, args.resolve === true)
      const { info, state, tracked } = await syncPr(args.url, context.sessionID, { optional: true })
      return text(
        [`Replied${reply.resolved ? " and resolved the thread" : ""}: ${reply.link}`, "", describe(info, state)].join("\n") + untracked(tracked),
      )
    },
  })

  editor.add({
    name: "pr_watch",
    options: { codemode: false },
    description: [
      "Watch a pull request in the background until something happens. It runs as a queue job (weight watch, no queue slot) that polls GitHub,",
      "so the session is not blocked: keep working, and the result arrives later as a new message. The board row is updated when you call it and again when it finishes.",
      'watch "ci": finishes when every check has finished (the message says pass or fail, or none if no checks ever appeared). It throws an error while a run is waiting for someone to approve it, because that never finishes by itself.',
      'Watching "ci" or "merge" throws an error while the PR has merge conflicts: resolve them first.',
      'watch "review": finishes on new review activity from someone else: a new review or comment, or a change of the review decision (including a reviewer requesting changes, even when the repository does not require reviews).',
      'Every watcher also finishes when the PR is merged or closed, and none is started for a PR that is already closed.',
      'watch "merge": finishes when the PR is merged or closed, or when it gets a merge conflict. It throws an error while CI is still running or has failed, while a required approval is missing, or while changes are requested: watch "ci" and "review" first, and start the merge watch once the PR is green and approved.',
      "A watcher is never killed for being old: after 60 minutes without any user action (in the CLI, web or app) it pauses, stays in the queue as paused, and resumes for another 60 minutes on the next user action.",
      "A new watcher of the same kind on the same PR replaces the old one. Stop one early with queue_cancel, and see yours with queue_status.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        watch: { enum: ["ci", "review", "merge"] },
        intervalSec: { type: "number", description: "Seconds between checks. Default 30, at least 10." },
        pauseAfterSec: {
          type: "number",
          description:
            "Pause the watcher after this many seconds without any user action. It stays in the queue and resumes, for another period of this length, on the next user action. Default 3600.",
        },
      },
      required: ["url", "watch"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { url: string; watch: WatchKind; intervalSec?: number; pauseAfterSec?: number }
      const ref = parsePr(args.url)
      const result = await startWatch(ref.url, args.watch, context.sessionID, args)
      if (result.status === "closed")
        return text(`PR #${result.number} is already ${result.state.toLowerCase()}, so there is nothing to watch. No watcher was started, and the PR is no longer on the board.`)
      if (result.status === "refused") throw new Error(result.message)
      const synced = await syncPr(ref.url, context.sessionID, { optional: true }).catch(() => undefined)
      return text(
        [
          `Watching ${args.watch} of PR #${result.number} as ${result.id}${result.replaced ? ` (replaced ${result.replaced} older watcher${result.replaced === 1 ? "" : "s"})` : ""}. The session is not blocked: keep working, and the result arrives as a new message. Cancel it with queue_cancel ${result.id} if it is no longer needed.`,
          synced ? `\n${describe(synced.info, synced.state)}${untracked(synced.tracked)}${synced.auto ? `\n\n${synced.auto}` : ""}` : "",
        ].join(""),
      )
    },
  })
}
