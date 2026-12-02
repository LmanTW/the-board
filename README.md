# the-board

An [OpenCode](https://opencode.ai) plugin that gives coding agents a shared board: a roadmap, PR tracking with
automatic review, CI and merge watchers, a human question inbox, and a memory-aware command queue.

It is for running several agents at once without losing track of them. Agents work through the board's tools instead of
raw `gh` and shell, so what you see on the board is what is actually going on.

## What you get

- **Roadmap.** Agents keep a tree of tasks current with `task_update`. Each row shows the agent working on it, the
  task, its PRs and its status. Finished root tasks can be archived, and any task can be deleted from its menu
  (after a confirmation that lists what goes with it).
- **Pull requests.** `pr_create`, `pr_comment`, `pr_conversations`, `pr_reply`, `pr_edit`, `pr_close`, `pr_view`,
  `pr_status` and `pr_watch` wrap `gh` and keep the board in sync. Raw `gh pr ...` calls are rejected.
- **Automatic review cycle.** When an agent opens a PR the board asks for a review (by default it mentions `@claude`)
  and starts the review watcher. When the PR is approved it starts the CI watcher, then the merge watcher. A PR with
  no watcher running gets one on a timer, so an agent that only *says* it will start one does not leave a PR
  unwatched.
- **Questions.** `board_ask` puts a question, with options and a recommended answer, in your inbox instead of ending
  the agent's turn with a question in chat. You answer from the board and the agent wakes up with the answer.
- **Command queue.** `run_queued` runs tests, builds and other heavy commands with a concurrency limit, a free-memory
  check, a per-command memory budget and timeouts. Jobs survive plugin reloads and server restarts, and a background
  job wakes the agent when it finishes.
- **Wake-ups.** Finished watchers, commands and answered questions arrive as a new message in the session that asked.
  Everything that is ready for a session within a few seconds (command results, watcher results, answers to
  questions) is sent as one message, and a message is held back while the session is in a tool call.
- **Agent names.** Every root session gets a unique name (Alma, Arlo, Cleo, ...), freed when the session is deleted,
  so you can tell agents apart on the board.
- **Terminal and web UI.** A panel in the OpenCode TUI (`/board`) and the same board in a browser, served on the
  OpenCode server's own port. The web board runs on a WebAssembly build of OpenTUI, vendored in this repository
  ([VENDORED.md](VENDORED.md)).

## Requirements

- OpenCode 2.x.
- Linux. The queue reads `/proc` to measure memory and to find a job's processes.
- [`gh`](https://cli.github.com), authenticated (`gh auth status`). The PR tools only work with GitHub.
- [Bun](https://bun.sh) is only needed to run the tests.

## Install

```sh
opencode plugin add opencode-the-board
```

or add it to `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-the-board"]
}
```

To pass options (see [docs/configuration.md](docs/configuration.md)):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-the-board",
      "options": { "reviewRequest": "@claude please review this pull request.", "capacity": 4 }
    }
  ]
}
```

To run it from a checkout, point `plugins` at the directory: `"plugins": ["/path/to/the-board"]`. Installing straight
from GitHub works too: `opencode plugin add github:LmanTW/the-board`.

One entry loads every part: the server part (tools and hooks), the TUI part and the RPC contract between them.

## Use

Open the board with the `/board` slash command or **Open the board** in the command palette. It has three tabs, on
`1`, `2` and `3`, and `tab` or the arrow keys switch between them:

| Tab       | Shows                                                                                    |
| --------- | ---------------------------------------------------------------------------------------- |
| PRs       | Open pull requests grouped by state (needs human, fixing CI, waiting for review, ...).   |
| Questions | Questions the agents are waiting for you to answer.                                      |
| Roadmap   | The task tree, with the agent, the PRs and the status of each task, archived tasks last. |

`up` and `down` move the selection, `return` opens it, `escape` or `q` closes the panel. Clicking works too. A PR or
a task opens a menu with *Go to the session*, *Open the PR in the browser* and *Reveal the task*. Clicking a job in the
queue panel at the bottom goes straight to the session that started it.

### Web

The board is also served at `/api/board` (alias `/board`) on the port the OpenCode server already listens on, behind
OpenCode's own authentication. Turn it off with the `web: false` option.

### Agents

The plugin adds its rules to the system prompt (see [`AGENTS.md`](AGENTS.md)), so agents know to ask with
`board_ask`, track work with `task_update`, open PRs with `pr_create`, run heavy commands with `run_queued` and wait for
a watcher's message instead of polling. Set `context: false` to leave them out and write your own.

| Tool                                                              | What it does                                                         |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| `task_update`, `task_list`, `task_remove`                         | Create, update, list and remove roadmap tasks.                       |
| `pr_create`, `pr_edit`, `pr_close`, `pr_view`                     | Open, change, close and read a PR.                                   |
| `pr_comment`, `pr_conversations`, `pr_reply`                      | Comment, read review threads, answer and resolve them.               |
| `pr_status`                                                       | Read CI, review and conflict state, and update the board row.        |
| `pr_watch`                                                        | Watch a PR for `review`, `ci` or `merge` in the background.          |
| `board_ask`                                                       | Ask the human a question with options; the answer arrives as a message. |
| `run_queued`, `queue_status`, `queue_cancel`                      | Run, inspect and cancel queued commands; results arrive as messages.   |

## How it works

- The board's data (tasks, PRs, questions, agent names) lives in OpenCode's plugin storage, per project.
- The queue keeps its state and logs in `~/.local/share/opencode/command-queue`. A job that was running when the
  machine rebooted is reported as lost; queued jobs still run.
- Wake-ups are delivered with `session.prompt` as a steering message, so they reach an idle session and wait for a
  busy one.
- The roadmap is never added to a model request. Changing it would rewrite the whole prompt cache, so agents call
  `task_list` when they need it.

## Develop

```sh
bun install
bun test
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
