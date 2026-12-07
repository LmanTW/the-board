# Changelog

## 0.1.0

First public release.

- `pr_comment` refuses a comment that mentions `@claude` without starting with `@claude review`, and `pr_reply` refuses
  to ask for a review at all, because Claude ignores both.
- Roadmap of tasks with agent names, attached PRs, statuses and an archive. `task_list` gives an agent the whole
  roadmap with its own name, its tasks marked "(you)" and the owner of every other task. A task, active or not, can be deleted from
  its menu after a confirmation; its subtasks and its PR rows go with it and the PRs' watchers stop.
- The roadmap follows the PRs: a task moves to `in_review` when its first PR opens and to `completed` when its last PR
  merges (with its subtasks done), and a `working` task that has not changed for 4 hours is raised with its agent, attached to the next wake-up message.
- PR tools (`pr_create`, `pr_comment`, `pr_conversations`, `pr_reply`, `pr_edit`, `pr_close`, `pr_view`, `pr_status`,
  `pr_watch`) and a guard that rejects raw `gh pr` calls.
- Automatic review cycle: a review request and review watcher on `pr_create`, then CI and merge watchers after an
  approval, and a timer that starts a watcher for any PR without one.
- `board_ask` question inbox, with side questions to the agent. `board_ask` and `run_queued` return at once and the
  answer or result arrives as a message, so a plugin reload or a server restart cannot leave a call hanging.
- Command queue (`run_queued`, `queue_status`, `queue_cancel`) with concurrency, memory limits, timeouts, per-project
  Nix environments and persistence across restarts.
- Wake-ups for finished commands, watchers and answered questions, merged into one message per session (`batchMs`).
- TUI panel (`/board`) and a web board on the OpenCode server's port.
- The OpenTUI wasm fork behind the web board is vendored in `vendor/opentui`, so the web bundle rebuilds with
  `bun run build:web` and no outside checkout. `opentui.wasm` rebuilds too, from a Zig downloaded and checksummed by
  `scripts/zig.sh`, with no Nix; both outputs are byte-identical to the committed ones.
- Options: `context`, `reviewRequest`, `web`, `nix`, `nixEnvDir` and the queue limits.
