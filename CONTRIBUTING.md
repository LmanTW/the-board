# Contributing

Thanks for helping with the-board.

## Setup

```sh
git clone https://github.com/LmanTW/the-board
cd the-board
bun install
bun test
```

To try your changes, point OpenCode at the checkout in `opencode.jsonc`:

```jsonc
{ "plugins": ["/path/to/the-board"] }
```

A server plugin is loaded when the server starts, so run `opencode service restart` after changing `src/index.ts` or
anything it imports. The TUI part (`src/tui.tsx`, `src/tui-host.tsx` and the shared view) reloads with the TUI.

## Layout

| Path                    | What                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `src/index.ts`          | Server part: hooks, wake-ups, watchers, agent names.                                  |
| `src/tools/`            | The tools agents call (`task_*`, `pr_*`, `board_ask`, `run_queued`, ...).             |
| `src/queue.ts`          | The command queue: scheduling, memory limits, persistence, wake delivery.             |
| `src/windows.ts`        | What the queue needs from Windows: Git Bash, job objects, process times.              |
| `src/github.ts`         | GitHub through its API, and the PR state rules.                                     |
| `src/gitlab.ts`         | GitLab: the same operations for merge requests.                                     |
| `src/forge/http.ts`     | The one HTTP client for every host: token header, redirects kept on the host, errors.|
| `src/forge/accounts.ts` | The account list: a default per host, a pin per project, tokens in a 0600 file.      |
| `src/view/accounts.tsx` | The accounts screen, shared by the TUI panel and the web page.                      |
| `src/forge.ts`          | One front for both hosts; a URL says which one it is.                               |
| `src/pr-watcher*.ts`   | The PR watcher: what changed between two polls (`pr-watcher.ts`) and the loop (`pr-watchers.ts`). |
| `src/view/`             | The board's layout, written once: `Board.tsx` draws it for any host (`host.ts` is what a host provides). |
| `src/tui.tsx`, `src/tui-host.tsx` | The OpenCode TUI: the side panel, and the host that maps OpenCode's dialogs, toasts, theme and keymap. |
| `src/web/`              | The web host: it draws its own dialogs and toasts on the same view.                   |
| `src/rpc.ts`            | Typed contract between the server part and the UIs.                                   |
| `AGENTS.md`             | The rules given to agents. It is read at startup and added to the system prompt.      |
| `vendor/opentui/`      | The OpenTUI wasm fork that builds the web board. See [VENDORED.md](VENDORED.md).      |
| `web/`                 | The built web board (`bundle.js`, `opentui.wasm`) and its font (`fonts/`, OFL).            |
| `test/`                 | Tests (`bun test`).                                                                   |

## Guidelines

- Keep `AGENTS.md` and the tool descriptions in step with the behaviour. Agents only know what they are told.
- Never put the roadmap or any state that changes between requests in the system prompt or the messages sent to the
  model: it invalidates the prompt cache for the whole conversation.
- Wake-up messages are Markdown with a heading (`# Queued Command Result`, `# PR #12 merged`, ...).
- Tools never block. A tool that has to wait for something (a command, a human, GitHub) returns at once and the outcome
  is delivered as a message. A promise held in the plugin while a tool call waits on it is lost when the plugin reloads,
  and the call then hangs.
- Task titles and queued-command descriptions are 2 to 5 words and start with a capital letter.
- Add a test for logic that does not need a running OpenCode (`test/pure.test.ts` has examples).

## The web board

`web/bundle.js` and `web/opentui.wasm` are built files, committed so the plugin works without a build step. They are
built from `vendor/opentui`, a copy of a fork of [OpenTUI](https://github.com/anomalyco/opentui) with a wasm build
(see [VENDORED.md](VENDORED.md)). Changes to `src/view/` or `src/web/` change the bundle, so rebuild and commit it:

```sh
bun run build:web           # opentui.wasm and bundle.js; downloads the pinned Zig once, needs no Nix
bun run build:web -- --js   # only bundle.js (needs just Bun)
```

`bun test` runs only `test/`, not the vendored OpenTUI tests.

## Pull requests

Keep a PR focused on one change, describe what changed and why, and make sure `bun test` passes. Link the issue it
closes with `Closes #12` in the description. If you changed anything under `src/view/` or `src/web/`, include the rebuilt
`web/` files (see above).

### PR titles

A PR title is `type(scope): summary`, in the style of [Conventional Commits](https://www.conventionalcommits.org). If the
PR is squash-merged, its title becomes the commit message, so the title is the part that matters.

- **type** is one of:

  | Type       | Use it for                                                        |
  | ---------- | ----------------------------------------------------------------- |
  | `feat`     | A new feature or option.                                          |
  | `fix`      | A bug fix.                                                        |
  | `perf`     | A change that makes something faster or cheaper to run.           |
  | `refactor` | A change that alters no behaviour.                                |
  | `docs`     | Documentation only (README, `docs/`, this file, `AGENTS.md` text that is not a rule change). |
  | `test`     | Tests only.                                                       |
  | `build`    | Packaging, dependencies, the web build, `vendor/`.                |
  | `ci`       | The GitHub Actions workflows.                                     |
  | `chore`    | Anything else that does not change the plugin's behaviour.        |

- **scope** is the part of the plugin you changed, in lowercase. It is optional, and you may leave it out for a change
  that spans several parts. Use one of these:

  | Scope     | Covers                                                                      |
  | --------- | --------------------------------------------------------------------------- |
  | `queue`   | `run_queued`, the command queue, limits, wake-ups.                          |
  | `pr`      | The `pr_*` tools, the watchers, the PR states.                              |
  | `tasks`   | The roadmap and the `task_*` tools.                                         |
  | `ask`     | `board_ask` and the question inbox.                                         |
  | `tui`     | The terminal panel (`src/tui.tsx`, `src/tui-host.tsx`).                     |
  | `web`     | The web board (`src/web/`, `src/view/`, `web/`).                            |
  | `agents`  | `AGENTS.md` and the descriptions of the tools: the words agents are given.  |
  | `names`   | Agent names.                                                                |
  | `vendor`  | `vendor/opentui` and its build.                                             |

- **summary** is in the imperative, lowercase, with no full stop at the end, and short enough to fit in about 70
  characters. Say what the change does, not what you did: "reject a waiting call on reload", not "fixed a bug".
- Mark a breaking change, such as a renamed or removed option or tool, with `!` before the colon: `feat(queue)!: rename
  maxWaitSec to maxQueueSec`. Say what users have to change in the description.

Examples:

```text
feat(tui): show the PRs of a task on its roadmap row
fix(queue): reject a waiting run_queued call when the plugin reloads
perf(agents): stop adding the roadmap to every request
docs: describe the configuration options
build(vendor): rebuild the web bundle from the vendored OpenTUI
test(pr): cover a CI failure that turns into a pass
```

A PR that is not ready for review is opened as a draft. Do not put `WIP` or an issue number in the title.

### Review cycle

Every PR goes through the same cycle before it can be merged, whoever wrote it. Claude reviews first; a human merges.

1. **Open the PR** with a title as above and a description that says what changed and why. For a PR written by an agent,
   this is `pr_create`, which then does steps 2 and 3 by itself.
2. **Ask Claude to review.** Comment on the PR with `@claude review this pull request.` The comment must start with `@claude review`: Claude ignores one that begins with anything else, so the `pr_comment` tool refuses a comment that mentions `@claude` without starting that way. Claude's review is the
   first review a PR has to pass.
3. **Watch for the review.** The board watches the PR and tells the agent; a person just waits for the
   notification. The review arrives as comments on the code and a review decision.
4. **Answer every comment.** Reply in the thread, saying what you changed or why you did not, and resolve it once it is
   dealt with. Do not resolve a comment you have not answered. Agents use `pr_conversations` and `pr_reply`.
5. **Push the fixes and ask again.** After pushing, comment `@claude review again.` and go back to step 3. Repeat
   until Claude approves the PR. A review is not passed because the comments stopped: it is passed when the PR is
   approved.
6. **Wait for CI.** Once Claude has approved, CI has to pass. If it fails, fix it and push. If the fix changes the code
   in a way a reviewer should see, ask Claude to review again (step 5). A CI run that is waiting for someone to approve
   it does not start by itself, so ask a maintainer.
7. **A human merges.** When the PR is approved by Claude and CI is green, the PR is waiting to be merged. Nobody merges
   it until a human does.

Resolve merge conflicts with the base branch as soon as they appear (the board shows `resolving_conflicts`): they stop CI
from running on some hosts and they stop the PR from being merged.

#### Rules

- **A PR needs Claude's approval before it is merged.** No exceptions for small changes, docs or tests. If a human
  decides to merge without it, that is their call to make, and they should say why on the PR.
- **Only a human merges.** An agent never merges a PR, not its own and not another's, and never turns on auto-merge.
  The plugin helps here: it has no merge tool, and it rejects a raw `gh pr merge` in an agent's shell. An agent's last
  step is to leave the PR approved, green and conflict-free, and to wait: the board reports when the human merged or closed it.
- **An agent does not approve its own PR** and does not dismiss or work around a review.
- **Do not leave a PR before it is merged** unless a human says so. If you are blocked on a decision, ask for it on the
  board (`board_ask`) instead of waiting in a comment.

The plugin cannot force the first rule on GitHub. To make GitHub enforce it, turn on branch protection for `main`:
require a pull request, require one approving review, and require the CI check to pass. Then the merge button stays
disabled until both are met. Without branch protection GitHub reports no review requirement, so the board cannot tell an
unreviewed PR from an approved one: the rule then rests on people and agents following it.

Contributors from outside get the same cycle: a maintainer will ask Claude to review your PR if it has not been, and
will merge it once it is approved and green.

## Issues

Search the open and closed issues first. One problem or request per issue.

### Issue titles

An issue title is `type(scope): summary` too, with the same scopes as a PR, but its type says what kind of issue it is:

| Type       | Label           | Use it for                                                  |
| ---------- | --------------- | ----------------------------------------------------------- |
| `bug`      | `bug`           | Something does not work as documented, or breaks.           |
| `feat`     | `enhancement`   | A feature or option you would like.                         |
| `docs`     | `documentation` | Documentation that is missing, wrong or unclear.            |
| `question` | `question`      | A question about using the plugin, if the docs do not answer it. |

The summary is lowercase with no full stop, like a PR's, but it describes the problem or the wish, not your preferred
fix. Write "a PR watcher is not restarted after a plugin reload", not "fix run_queued" or
"run_queued is broken".

```text
bug(queue): a queued job is not reported after a plugin reload
bug(pr): a comment made while the plugin was down is not reported
feat(pr): option to choose the reviewer that pr_create asks
feat(web): sign out button on the web board
docs: the nixEnvDir option is not mentioned in the README
question(queue): can a heavy job run next to a light one?
```

Maintainers apply the labels. `good first issue` marks something a newcomer can take, and `help wanted` marks something
we would like a hand with.

### What to put in a bug report

- What you did, what you expected, and what happened instead.
- The versions of the plugin and of OpenCode (`opencode --version`), your operating system, and which git host (and platform) the problem is with.
- Your plugin options from `opencode.jsonc`, with anything secret removed.
- The relevant lines of the server log, `~/.local/share/opencode/log/opencode.log` (lines with `role=server`), and for a
  queue problem the job's log, whose path the result message prints.
- Whether it happens every time, and whether it still happens after `opencode service restart`.

Do not paste tokens, passwords or private repository names.
