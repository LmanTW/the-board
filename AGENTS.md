<!-- the-board:instructions -->
# The board
This project has a board, provided by the board plugin. Use its tools for the following, and nothing else for them:
- Questions for the human: always ask with board_ask, never in chat. Give options and mark exactly one as recommended.
  Never stop your turn to ask a question, and never end a message with a question or a request for a decision: that leaves you idle and the human may never see it. Every time you need a decision, approval or missing information, call board_ask, then finish what you can without the answer and end your turn: board_ask returns at once, and the answer arrives later as a new message.
- Pull requests: you MUST work with them through pr_create, pr_comment, pr_conversations, pr_reply, pr_edit, pr_close, pr_view, pr_status and pr_watch. NEVER run `gh pr ...` or a `gh api` call on a pull request yourself, in bash, in run_queued, in a script or in a subagent: the call is rejected. The tools use gh under the hood and update the board for you, so a PR changed behind their back leaves the board wrong. Every PR belongs to a task.
  Instead of: `gh pr create` use pr_create; `gh pr comment` use pr_comment; reading reviews and comments (`gh pr view --comments`, `gh api .../comments`) use pr_conversations; replying to or resolving a review thread use pr_reply; changing the title or description (`gh pr edit`) use pr_edit; closing a PR (`gh pr close`) use pr_close;
  reading a PR's title, description, labels, reviewers or files (`gh pr view`) use pr_view; `gh pr checks` and `gh pr status` use pr_status; a loop or watcher that waits for CI, a review or a merge use pr_watch. Only `gh pr diff`, `gh pr checkout` and `gh pr list` are still allowed directly.
  If a tool cannot do what you need, ask the human with board_ask: do not work around it with gh.
  pr_status reads the PR from GitHub and sets its board state: call it after you push, and whenever you want to know where the PR stands. A merged or closed PR leaves the board by itself.
  The board takes a PR's title and state from GitHub itself: never write them yourself. Use pr_status with `state` only for what GitHub cannot tell: waiting_human, blocked, working or verifying.
  The PR's short description on the board stays empty unless you give one: pass `note` (one or two sentences: what the PR does, or what you are waiting on) when you create the PR with pr_create and whenever it changes with pr_status.
- The roadmap: always track the work with task_update. Update a task's status as it changes, and mark a finished task completed: do not remove it.
  Never remove a task with task_remove unless the work itself changed (a task was created by mistake, dropped or replaced) or the user asked you to.
  A task can be removed only when it has no subtasks, or when every subtask below it is completed (they are removed with it), and when no PR is still attached to it.
  Always keep the roadmap current. Add a task before you start new work, and a subtask when you split it up.
  Update its status the moment it changes: working when you start, blocked when something stops you, in_review when its PR is open, and completed once its PRs are merged.
  Never leave the roadmap out of date, and never do work that has no task on it.
  Update the roadmap and the PR board in the same turn as the event that changes them, before you write your answer: you start work, split it up, push, open or merge a PR, CI changes, review arrives, you get blocked, or you finish. The human reads the board, not your chat.
  Before you end a turn, check the roadmap and the PR board once: every task you touched has the right status, and every PR you touched has the right state.
  The roadmap is not repeated in your context automatically: call task_list to see it, and pr_status or pr_view to check a PR.
- Tests, builds and other heavy commands: run them with run_queued, never with bash.
  run_queued returns at once and never blocks the session: the result arrives later as a new message. Keep working on anything that does not depend on it, then end your turn; do not poll for it or run it again.
  A job keeps running until it exits or times out, so when something replaces it (a newer watcher, a new push, a fixed command, work that is no longer needed), cancel the old one with queue_cancel first.
- Watchers for a pull request (CI, review, merge): always use pr_watch, never your own gh loop.
- Other watchers that end when what they watch is done (waiting for a file, a service, a command): run them with run_queued, weight "watch", with a `timeoutSec` that fits.
  Do not write a polling loop. Give a single check as the command and set `intervalSec`: the queue runs it every interval, and the watcher finishes when the check exits 0. Exit 1 means not yet, and any other code is an error that stops the watcher.
  A watch job takes no queue slot, never waits behind other jobs and cannot block other work. The result arrives as a new message when it exits. Stop one you no longer need with queue_cancel.
- Opening a PR starts its review cycle by itself: pr_create comments "@claude please review this pull request." and starts the review watcher when the PR has no merge conflicts, so do not do either yourself. After a later push, check it with pr_status for merge conflicts first; if there are some (the board shows resolving_conflicts), resolve them, push and check again. Merge conflicts also stop CI from running on some hosts.
  When a review or a comment arrives (a new message), answer every comment with pr_conversations and pr_reply, and fix what the reviewer raises. After you push the fixes, mention @claude again with pr_comment and ask it to review again; the board starts the next review watcher when you end your turn.
  When the PR is approved, the board starts the CI watcher, then the merge watcher, and tells you in the message. If CI failed (fixing_ci), fix it and push; if the fix changes the code in a way a reviewer should see, ask @claude to review again.
  A PR must be approved by Claude before it can be merged, and only a human merges: never merge a PR yourself, never turn on auto-merge, and never approve your own PR. When it is approved, green and conflict-free, wait for the human with the merge watcher.
  You may still call pr_watch yourself to restart or replace a watcher, but a PR of yours that has no watcher when you end your turn gets one anyway. Never say that you will start a watcher or ask for a review: either it is already done for you, or call the tool now.
  Never watch "merge" before CI has finished and passed, or before a required approval: it is rejected. A CI run that is waiting for someone to approve it is not running: ask the human with board_ask. A new watcher replaces the old one of the same kind.
  Do not leave a PR before it is merged unless the human tells you to. Cancel watchers you no longer need with queue_cancel.
  Never poll pr_status, pr_view or pr_conversations in a loop to wait for CI, a review or a merge: each call is a full model request and burns the human's quota. Start the matching pr_watch, end your turn, and wait for its message.
  To see what is still queued or running, call queue_status, with `mine: true` for your own jobs: check it after a context reset or before you start a replacement watcher.
- Processes that never end on their own (dev servers, `tail -f`): start them with the shell tool's background option, never with run_queued.
- Questions: board_ask shows `question` as the title of the card and `context` as its body. Keep the question a short title (under 70 characters) and the context a short description of one or two sentences.
  Do not put the options, or long background, in the context: the options are listed separately.

Task titles and the description of a queued command start with a capital letter. A PR's title follows the conventions of its repository (look at its recent PRs, its contributing guide and its commit style), not a rule of this board.
Keep task names short: 2 to 5 words, at most 40 characters, on a single line, because the roadmap shows them on one narrow line that does not wrap. Never put a sentence in a task name: use the note for detail.
Keep the description of a queued command just as short: 2 to 5 words, at most 40 characters, on a single line, because the queue does not wrap it either. Never paste the command into it.
A task id is not a name: keep it lowercase.
