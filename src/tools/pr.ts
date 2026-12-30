import { commentOnPr, closePr, conversations, createPr, describe, editPr, replyToThread, viewPr } from "../forge.js"
import { STATES, STATE_IDS, type StateID } from "../states.js"
import { normalizeTaskId } from "../tasks.js"
import { text, urlProperty, type Editor, type Services } from "./context.js"
import { untracked, withAuto, type SyncPr } from "./sync.js"
import { REVIEW_REQUEST, reviewRequestProblem } from "./watcher.js"
import type { PrWatchers } from "../pr-watchers.js"

const stateHelp = STATES.map((s) => `- ${s.id}: ${s.description}`).join("\n")

export function registerPrTools(editor: Editor, { ctx, tasks, sessionInfo, options, forge }: Services, syncPr: SyncPr, watchers: PrWatchers) {
  const reviewRequest = options.reviewRequest === undefined ? REVIEW_REQUEST : options.reviewRequest
  const asksForReview = typeof reviewRequest === "string" && reviewRequest.trim() !== ""
  editor.add({
    name: "pr_create",
    options: { codemode: false },
    description: [
      "Open a pull request (a merge request on GitLab) on the host of the git remote, as this project's account for that host, and put it on this project's board. Use this instead of `gh pr create` and `glab mr create`.",
      "Push the branch first. Every PR belongs to a task: create the task with task_update first and pass its id.",
      "The board reads the PR's title and state from the host itself and keeps them in sync by itself: you do not report them.",
      "Give `note` a short description for the board (one or two sentences: what the PR does, or what you are waiting on); it stays empty otherwise.",
      asksForReview
        ? `The review cycle starts by itself: when the PR has no merge conflicts, this tool comments "${reviewRequest}". The PR is watched from then on: everything that happens to it (comments, reviews, review status, CI, conflicts, merged, closed) arrives as a new message, so you start no watcher.`
        : "The PR is watched from then on: everything that happens to it (comments, reviews, review status, CI, conflicts, merged, closed) arrives as a new message, so you start no watcher.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        title: { type: "string", description: "PR title. Follow the naming convention of this repository." },
        body: { type: "string", description: "PR description. Markdown allowed." },
        task: { type: "string", description: "Id of the task this PR belongs to." },
        base: { type: "string", description: "Base branch. Defaults to the repository's default branch." },
        head: { type: "string", description: "Head branch. Defaults to the current branch. For a branch of a fork write owner:branch." },
        repo: { type: "string", description: "The repository to open it on, as owner/name, when the one the git remotes suggest is not the one you want. By default the board uses the remote named upstream, else github, else origin, as gh did, so a fork's clone opens requests on the repository it was forked from." },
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
      const args = input as { title: string; body: string; task: string; base?: string; head?: string; repo?: string; draft?: boolean; note: string }
      const taskId = normalizeTaskId(args.task)
      if (!(await tasks.get(taskId))) throw new Error(`unknown task "${taskId}": create it with task_update first, then call pr_create again.`)
      const session = await sessionInfo(context.sessionID)
      const { url, notes: chosen } = await createPr(forge, args, session?.directory ?? ctx.location.directory, options.gitlabHosts)
      const opened = await syncPr(url, context.sessionID, { task: taskId, note: args.note })
      const { info, state } = opened
      const lines = [`Opened ${describe(info, state)}`, ...chosen, ""]
      if (opened.auto) lines.push(opened.auto, "")
      if (asksForReview) {
        try {
          await commentOnPr(forge, url, reviewRequest as string)
          lines.push("Posted the review request on the PR.")
        } catch (error) {
          lines.push(`Could not post the review request (${error instanceof Error ? error.message : String(error)}): post it yourself with pr_comment.`)
        }
      }
      watchers.hurry(url)
      lines.push(
        "The PR is watched from now on: everything that happens to it (comments, reviews, review status, CI, conflicts, and when it is merged or closed) arrives as a new message. Nothing to start; carry on with other work, or end your turn.",
      )
      if (info.mergeable === "CONFLICTING") lines.push("It has merge conflicts with its base: resolve them, push and check with pr_status.")
      return text(lines.join("\n"))
    },
  })

  editor.add({
    name: "pr_view",
    options: { codemode: false },
    description: [
      "Read a pull request or merge request: title, description, state, author, branches, labels, assignees, requested reviewers, latest reviews, size and dates.",
      "Pass `files` to also list the changed files. Use this instead of `gh pr view` and `glab mr view`.",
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
      return text(await viewPr(forge, args.url, args.files === true))
    },
  })

  editor.add({
    name: "pr_status",
    options: { codemode: false },
    description: [
      "Read a pull request or merge request and update its row on the board: CI results, review decision, merge conflicts and whether it is open.",
      "A merged or closed PR is removed from the board. Call it after you push to a PR and whenever you want to know where it stands.",
      "The title and the state come from the PR itself: you never write them. The short description (`note`) stays as it is unless you pass a new one.",
      "Pass `state` only for what the host cannot tell: waiting_human when you need a human (see board_ask), blocked, working or verifying.",
      "The next sync from the host replaces that state, except waiting_human, which stays until you set another.",
      "",
      "States:",
      stateHelp,
    ].join("\n"),
    input: {
      type: "object",
      properties: {
        url: urlProperty,
        state: { enum: [...STATE_IDS], description: "Override the board state. Leave it out to take the state from the host." },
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
      "Post a comment on a pull request or merge request. Use this instead of `gh pr comment` and `glab mr note`. For a reply inside a review thread use pr_reply. To ask Claude for a review (or for another one after you pushed fixes), the comment must START with \"@claude review\", for example \"@claude review again: the queue comments are fixed\": Claude ignores a comment that begins with anything else.",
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
      const link = await commentOnPr(forge, args.url, args.body)
      const synced = await syncPr(args.url, context.sessionID, { optional: true })
      return text(withAuto([`Commented: ${link}`, "", describe(synced.info, synced.state)].join("\n") + untracked(synced.tracked), synced))
    },
  })

  editor.add({
    name: "pr_edit",
    options: { codemode: false },
    description: [
      "Change the title and/or the description (body) of a pull request or merge request. Use this instead of `gh pr edit` and `glab mr update`.",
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
      await editPr(forge, args.url, args)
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
    description: "Close a pull request or merge request without merging it. Use this instead of `gh pr close` and `glab mr close`. A closed PR leaves the board. Pass `comment` to say why.",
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
      await closePr(forge, args.url, args.comment)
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
      const listing = await conversations(forge, args.url, args.all === true)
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
      const reply = await replyToThread(forge, args.url, args.thread, args.body, args.resolve === true)
      const { info, state, tracked } = await syncPr(args.url, context.sessionID, { optional: true })
      return text(
        [`Replied${reply.resolved ? " and resolved the thread" : ""}: ${reply.link}`, "", describe(info, state)].join("\n") + untracked(tracked),
      )
    },
  })
}
