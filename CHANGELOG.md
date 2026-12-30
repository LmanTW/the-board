# Changelog

## 0.1.0

First public release.

- Fixed: the web board's colors did not match the TUI. They were OpenCode's default theme of an older version (white-grey text, orange
  selection, #0a0a0a page). They now are the ones OpenCode v2.4 draws with, read off a truecolor capture of the TUI: white text, blue
  selection and headings, the panel's #141414, and a dialog one step lighter. The light palette follows the theme's light values.
- The web board follows the browser's light or dark setting, live: the board's colors, the page behind it, the scrollbars and
  the sign-in form all switch when the setting does, without a reload. The light palette keeps every text color at 4.5:1 or
  more against its page.
- The wording follows OpenCode's across the board, not only in the account dialogs: menu items are short and sentence case without articles
  ("Copy title", "Go to session", "Open PR in browser", "Delete task", "Remove account"), toasts have no final period, and palette commands are
  grouped under "Board" instead of each title starting with "Board:" ("Switch project", "Show roadmap", "Close board"). Dialog titles are bold
  with `esc` at the right, and the project switcher's footer action is lowercase ("accounts  ctrl+a").
- The account dialogs are laid out like OpenCode's own account list: a title with `esc`, a search box, "Add account" first and the accounts under a
  "Connected accounts" heading (select options take an optional `category`). The account in use has OpenCode's small square in the margin.
  Labels no longer end in "…" ("Add account", "All accounts", "Other"), as OpenCode's do not.
- The project bar is part of the board in the TUI too: `Project: <path>  ctrl+p projects  Account: <login> ctrl+a account` (two lines on a phone).
  The account selector moved there from the tab row. The TUI board keeps its own current project, so you can switch project whatever session
  is shown, and `/board` on the home screen opens the board as a full-screen page (inside a session it is still the side panel).
- Fixed: `pr_create` opened requests on a fork. Since the move off `gh` it read only the `origin` remote, which in a fork's clone is the fork,
  so the host answered 422 (the branch is not there). It now picks the repository from all remotes in `gh`'s order (`upstream`, `github`,
  `origin`, then the rest), names the head `owner:branch` when the branch is only on a fork, says which repository it chose, and takes an
  optional `repo` ("owner/name") to override.
- Git hosts are used through their APIs, not the `gh` and `glab` CLIs, which are no longer needed. The board has a list of git
  accounts that a person manages on the board itself (press `ctrl+a`, in the terminal panel and on the web page): add one for GitHub
  or GitLab (`github.com`, GitHub Enterprise or a self-hosted GitLab) by pasting a token into a masked field or importing the
  login of an installed `gh` or `glab`; the host checks the token and says whose it is. Each host has a default account, and
  each project can use another one on a host, so a personal and a work login can share a machine. The screen says which scopes a
  token needs and offers the page that makes one. A token is saved in a file only its owner can read, is sent only to its own
  host (a redirect to another host is not followed), never comes back out of the board's API, and is kept from agents: the
  guard rejects commands that read the accounts file or ask a CLI for its token. `GITHUB_TOKEN` and `GITLAB_TOKEN` (and
  `THE_BOARD_TOKEN_<HOST>`) still work when no account was added. A token a host refuses is marked on the list, and another
  account on that host is used meanwhile. `pr_create` now reads the repository and branch from git and opens the request
  through the API. The web page warns before a token is sent over a connection that is not private (http from another machine).
- Fixed: results of queued commands (failed, killed and successful alike) could stop reaching the agents of a project. A
  project can have several plugin instances at once (its main folder and each worktree are separate locations of the one
  project), but the queue kept one wake-up hook per project, the last to load. When OpenCode evicted that instance after an
  hour idle, the project had no hook left, though its main instance was alive, and every result for it waited, logged as "no
  waker". The queue now keeps a list of hooks per project, uses the newest, and removes only the one that goes away. A result
  that waits for lack of any hook is still kept (for a day) and goes out when one returns.
- Agents are pushed to use the measured weight. The queue remembers what each command taught (the same command line in the same
  folder of the same project, for a month, at most 300): the weight its last successful run advised, or "heavy" for a light
  command that was killed over its memory budget. When an agent queues that command again with another weight, the answer of
  `run_queued` says so at once ("you queued this as heavy, but an earlier run peaked at 900 MB ... queue it as light"), while the
  agent is still choosing weights. The command is queued as asked; the note is only advice. The agent rules, the tool
  description and the `weight` parameter now tell agents to choose the weight on purpose and to follow "Weight For Next Time".
- When a queued command succeeds, its result says which weight to give it next time, from the memory it used: the lightest
  weight whose budget holds its peak with the same half again of headroom the scheduler keeps ("Weight For Next Time"). A
  heavy command that used little is told to be light, so it can run beside others; a light one that finished close to its
  budget is told to be heavy; one that needs most of the heavy budget is told it is near the most the queue allows. A command
  that failed, was killed or cancelled gets no advice, since it did not show what a whole run takes, and a command that
  ended before the first measurement is told to keep its weight. The advice follows the RAM, because the budgets do.
- The web board asks for less still. It loads the board in pieces (`sync`): it tells the server which version (a short hash) it
  holds of each piece and gets back only the pieces that changed, so a reload that changes nothing costs about 15 bytes
  instead of the 5.8 KB (32 KB uncompressed) the whole board came to. It loads only the pieces the open tab reads, plus
  what every tab shows (the queue, the questions, the tab counts, which the server now counts); opening another tab loads
  its pieces then. A piece that changes on every reading (the load figures) is a piece of its own, and an agent that is at
  work no longer changes with the clock, so the big lists stay the same from one reading to the next. A command in the
  queue is sent with what the board draws of it, not its command line, folder or log path. One request is out at a time
  (what arrives meanwhile is one request after it), and the poll that keeps the load figures fresh runs every 14 seconds on
  a quiet board and every 5 on the Agents tab or while commands are queued. The hashes are kept with the saved boards, so
  a page load starts from them too. An older plugin without `sync` is still served the whole board.
- The web board uses much less network and feels faster:
  - The script and wasm are minified and sent with brotli where the browser takes it (gzip otherwise): about 930 KB on a cold
    load instead of 1.29 MB. The brotli copy is made once, in the background, when the file is first seen.
  - The page names each file with a version (`?v=` and a hash of the build), so the browser keeps them for a year and a
    reload or a return visit downloads nothing. A new build has a new version, so nothing stale is ever served.
  - The wasm download starts with the page, beside the script, instead of after it.
  - The event stream asks for the board's own events only, instead of every event of every session. Board updates that
    arrive in a burst become one reload, a stream that is down is retried after 2, 4, 8, 16 and then 30 seconds, and a
    project switch reuses the open stream.
  - A tab that is not on screen does not reload or poll; it catches up when it is shown again. The board also reloads at
    most once per few seconds when an event has just done so.
  - The last board of each project (up to eight, for a day) is kept in the browser. Opening the page, switching project or
    coming back shows it at once, and the fresh one replaces it a moment later. The project list opens at once from the last
    list and refreshes in the background. Signing out, or a 401, forgets all of it.
- The queue schedules smarter: a command that fits starts ahead of one that does not, so a `light` command runs beside a
  `heavy` one instead of waiting for it, and the machine is not left idle behind a big job. A command starts when a slot
  is free (`capacity` is now 5: a heavy command and two light ones), enough memory is free, and the memory promised to the
  running ones leaves room. A running command promises its whole budget at first and what it has actually used once it has
  run for 15 seconds, so a heavy command that turns out small shares the machine. A command passed over this way waits at
  most `starveSec` (90) seconds before nothing starts ahead of it any more.
- A `heavy` command may use 75% of the RAM (it was 50%): 12 GB on a 16 GB machine. The kernel's limit for a job is now capped at
  `totalBudgetPercent` of the RAM, so the budget times `hardLimitFactor` cannot go past the whole machine.
- In the queue a running command has a filled arrow (▶) and one that waits for its turn an empty circle (○), and the time at the end of each row has a column of padding on its right.
- `agent_dispatch` starts the new agent on the dispatcher's own model (provider, model and variant), not on whatever default
  OpenCode would pick. If the dispatcher's session does not say, OpenCode chooses as it does for any new session.
- On a touch screen nothing shows as hovered or selected: a row lights up only after a key moves the selection.
- Each row of the queue shows the agent that queued the command, before the time and after a dot ("amber · 2m"). On a phone
  the weight tag goes so the description keeps room and still ends in "…".

  The web board works on a phone: the page uses the device's width (it was shrunk from a 980 px layout), text is 16 px on a
  touch screen instead of 13, a tap clicks, a drag scrolls and the scroll carries on after the finger lifts and slows to a
  stop, a touch stops it, the on screen keyboard does not open by itself (the terminal's
  hidden text field has `inputmode="none"`, so a hardware keyboard still types), and on a narrow screen the tabs and pop-up
  menus use a layout that fits about 35 columns.
- Every queued job runs in a cgroup v2 of its own with a memory limit the kernel enforces (its budget times `hardLimitFactor`),
  no swap, and the whole job killed together, so a program that allocates faster than the once-a-second poll cannot take the
  host out of memory. All jobs together are held to `totalBudgetPercent` of the RAM, and their processes are first in line for
  the kernel's OOM killer. Where cgroups cannot be written the queue falls back to the poll; `hardLimit: false` turns it off.
- GitLab merge requests work like GitHub pull requests: the same PR tools, the same watcher (comments, discussions, reviews,
  approvals, pipeline jobs, conflicts, new commits, merged, closed) and the same board, through `glab`. A `/merge_requests/`
  URL is GitLab, so nothing needs setting; `pr_create` picks the host from the git remote, and `gitlabHosts` names a
  self-hosted GitLab whose host name does not say so. Raw `glab mr` calls are rejected like raw `gh pr` calls.
- The queue's memory limits are percentages of the machine's RAM (`minFreePercent`, `budgetPercent`), so the same settings
  fit a 4 GB and a 64 GB machine. `minFreeMb` and `budgetMb` still set a fixed size for a weight and win over the percentage.
- `agent_dispatch` starts a new named agent with a task as its first prompt, which says who started it and how to report
  back. The rules tell agents never to use it unless the human or their own task says to, and it is limited to three agents
  in ten minutes.
- `agent_send` lets an agent message another one by name. The message reaches the other agent as a wake-up prompt, merged
  with whatever else wakes it, and says who wrote it and how to answer. One agent may send another five messages in ten
  minutes, so two agents cannot answer each other without end.
- One OpenCode server runs the command queue. Two servers on one machine share `logDir`, and both used to write the
  state file, which reused job ids and overwrote jobs. The server that holds `queue.lock` runs jobs and saves the state;
  another server shows the queue, refuses `run_queued` and `queue_cancel` with a message that names the owner, and takes over
  within a second when the owner stops.
- `pr_comment` refuses a comment that mentions `@claude` without starting with `@claude review`, and `pr_reply` refuses
  to ask for a review at all, because Claude ignores both.
- Roadmap of tasks with agent names, attached PRs, statuses and an archive. `task_list` gives an agent the whole
  roadmap with its own name, its tasks marked "(you)" and the owner of every other task. A task, active or not, can be deleted from
  its menu after a confirmation; its subtasks and its PR rows go with it and the PRs' watchers stop.
- The roadmap follows the PRs: a task moves to `in_review` when its first PR opens and to `completed` when its last PR
  merges (with its subtasks done), and a `working` task that has not changed for 4 hours is raised with its agent, attached to the next wake-up message.
- PR tools (`pr_create`, `pr_comment`, `pr_conversations`, `pr_reply`, `pr_edit`, `pr_close`, `pr_view`, `pr_status`) and a guard
  that rejects raw `gh pr` calls.
- One watcher for every PR on the board, from the moment it is tracked until it is merged or closed. It reports new
  comments, reviews and thread replies, review status changes, CI (once, when it settles), merge conflicts, new
  commits, ready for review, merged and closed, merged into one wake-up message per session. A quiet PR is polled less
  often, one GitHub query per poll. It replaces the `pr_watch` tool and the review, CI and merge jobs.
- `board_ask` question inbox, with side questions to the agent. `board_ask` and `run_queued` return at once and the
  answer or result arrives as a message, so a plugin reload or a server restart cannot leave a call hanging.
- Command queue (`run_queued`, `queue_status`, `queue_cancel`) with concurrency, memory limits, timeouts, per-project
  Nix environments and persistence across restarts.
- Wake-ups for finished commands, watchers and answered questions, merged into one message per session (`batchMs`).
- The web board draws with a bundled monospace font (Commit Mono, SIL OFL 1.1, in `web/fonts`), loaded before the
  terminal measures its cells, so it no longer depends on the fonts of the system. A glyph the font lacks (`►`, `◄`)
  falls back to the system's monospace. The cell is exactly as wide as a character at every display scale (the font
  size follows the scale), so there are no wide gaps between characters at 110%, 120%, 140% or 160%.
- An Agents tab (`4`): every named agent with a PRs box and a Tasks box (shown only when it has any) and how
  long ago it was last active, busy agents first. Selecting one opens its session.
- TUI panel (`/board`) and a web board on the OpenCode server's port.
- The OpenTUI wasm fork behind the web board is vendored in `vendor/opentui`, so the web bundle rebuilds with
  `bun run build:web` and no outside checkout. `opentui.wasm` rebuilds too, from a Zig downloaded and checksummed by
  `scripts/zig.sh`, with no Nix; both outputs are byte-identical to the committed ones.
- Options: `context`, `reviewRequest`, `web`, `nix`, `nixEnvDir` and the queue limits.
