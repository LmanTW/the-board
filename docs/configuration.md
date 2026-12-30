# Configuration

Options go in the plugin entry of `opencode.jsonc`. Every option is optional.

```jsonc
{
  "plugins": [
    {
      "package": "opencode-the-board",
      "options": {
        "reviewRequest": false,
        "capacity": 4,
        "minFreePercent": { "heavy": 25 }
      }
    }
  ]
}
```

## Board

| Option          | Default                                         | Meaning                                                                                               |
| --------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `context`       | `true`                                          | Add the board rules ([`AGENTS.md`](../AGENTS.md)) to the system prompt. `false` leaves them out.      |
| `reviewRequest` | `"@claude review this pull request."`           | Comment `pr_create` posts on a new PR. Use another text for another reviewer, or `false` to post none. Claude only reacts to a comment that starts with `@claude review`. |
| `web`           | `true`                                          | Serve the web board at `/api/board` on the OpenCode server's port.                                    |
| `gitlabHosts`   | `[]`                                            | Hosts that are GitLab although the name does not say so, for example `["code.example.com"]`. `pr_create` opens a merge request with `glab` when the git remote is on one of them or its name contains `gitlab`, and a pull request with `gh` otherwise. Every other tool goes by the URL of the PR, so it needs no setting. |

The review request starts the review cycle for reviewers that react to a mention, such as the Claude GitHub app. Without
one, the watcher still reports every review and comment from anyone other than you, and every change of the review decision.

## Command queue

| Option              | Default                                           | Meaning                                                                          |
| ------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `capacity`          | `5`                                               | Total cost of the jobs that run at once. With the default costs: a heavy job and two light ones, or five light ones. |
| `lightCost`         | `1`                                               | Cost of a `light` job.                                                           |
| `heavyCost`         | `3`                                               | Cost of a `heavy` job. Two heavy jobs never run together; a heavy one leaves room for two light ones. |
| `watchCost`         | `0`                                               | Cost of a `watch` job. Watchers take no slot and never wait behind other jobs.  |
| `minFreePercent`    | `{ light: 6.25, heavy: 37.5, watch: 6.25 }`       | Free memory a job of that weight needs before it starts, as a percentage of the machine's RAM. |
| `budgetPercent`     | `{ light: 12.5, heavy: 75, watch: 12.5 }`        | Memory a job's processes may use, as a percentage of the machine's RAM. A job over it is killed and reported as such. |
| `minFreeMb`         | none                                              | A limit in MB for a weight, instead of its percentage.                           |
| `budgetMb`          | none                                              | A budget in MB for a weight, instead of its percentage.                          |
| `hardLimit`         | `true`                                            | Run every job in a cgroup with a memory limit the kernel enforces (see below). `false` leaves only the poll. |
| `hardLimitFactor`   | `1.25`                                            | The kernel's limit for a job is its budget times this, so the poll catches ordinary overuse first. |
| `totalBudgetPercent`| `85`                                              | All running jobs together may hold at most this share of the machine's RAM. |
| `starveSec`         | `90`                                              | How long a job that has no room yet lets the ones behind it go first (see below). `0` keeps strict order. |
| `defaultTimeoutSec` | `1800`                                            | Timeout of a command that gives none.                                            |
| `maxTimeoutSec`     | `7200`                                            | Upper limit for any timeout.                                                     |
| `maxWaitSec`        | `3600`                                            | A job still waiting for a slot after this long is dropped.                       |
| `maxLogMb`          | `512`                                             | A job whose log grows past this is killed.                                       |
| `batchMs`           | `3000`                                            | Results and answers for one session that arrive within this long of each other are sent as one message. |
| `logDir`            | `~/.local/share/opencode/command-queue`           | State file and job logs. Logs are kept for 7 days.                               |

### How the queue picks what runs

Commands start in the order they were queued, but a command that fits goes ahead of one that does not, so the machine is
not left idle behind a big job: while a `heavy` command runs, `light` ones run beside it, up to `capacity`.

A command starts when all of these hold:

- **A slot is free.** The costs of the running commands plus its own stay within `capacity`. Watchers cost nothing.
- **Enough memory is free** for its weight (`minFreePercent`).
- **The memory is promised.** The budgets the running commands hold, plus its own, stay within `totalBudgetPercent` of the
  RAM. A running command holds its whole budget at first. After 15 seconds it holds what it has actually used (its peak, plus
  half again, never under 3% of the RAM and never over its budget), so a command that turns out to be small makes room for others.
  The kernel's limit and the budget check still apply to every command, whatever it was promised.
- **Alone, it always runs.** Nothing running means nothing to protect.

A command that has no room yet is not passed over for ever: once it has been first in line for `starveSec` seconds, nothing
starts before it, the running ones finish, and it goes next. The queue panel shows a running command with ▶ and a waiting one with ○.

The memory limits follow the machine's RAM: on a 16 GB machine the defaults are 1 GB, 6 GB and 1 GB free, and 2 GB, 12 GB and
2 GB of budget, and on a 64 GB machine a heavy job may use 48 GB. A heavy job's budget is large on purpose: it is the job that
may need most of the machine. The scheduler counts it as holding that whole budget for its first 15 seconds, so a light
command starts beside a heavy one only once the heavy one has shown what it uses (or when `totalBudgetPercent` leaves room
for both budgets). The kernel's limit for a job is its budget times `hardLimitFactor`, but never more than
`totalBudgetPercent` of the RAM. Set a percentage for a weight with `minFreePercent` or
`budgetPercent`, or a fixed size with `minFreeMb` or `budgetMb`, which wins over the percentage for that weight. All four
merge with the defaults, so you can set one weight and keep the others.

### Which weight a command should have

When a command succeeds, its result ends with a "Weight For Next Time" section. The queue measures the memory of the command and
everything it started once a second, and picks the lightest weight whose budget holds the peak with half again as headroom (the
same margin the scheduler keeps for a running command). So a `heavy` command that peaked at 900 MB is told to run as `light`
next time, a `light` one that peaked at 1.9 GB is told to run as `heavy`, and one that needs most of the heavy budget is told it
is near the most the queue allows. The agent rules tell agents to follow it. A command that failed, timed out, was cancelled or
killed gets no advice, because it did not show what a whole run takes.

The queue remembers what each command taught, by command line, folder and project, for a month (at most 300 commands). When an
agent queues a command again with a different weight than the one it learned, the answer of `run_queued` carries a note with the
weight to use and why. A light command that was killed for going over its budget teaches `heavy`. The command is still queued
with the weight the agent asked for: the note is advice. The peak is a once-a-second sample, so a very short spike
can be missed: the advice keeps half again over the peak for that reason.

### A limit the kernel enforces

The queue polls a job's memory once a second and kills it when it is over budget. A program that allocates a few GB in
under a second is past that before the next poll, and the host runs out of memory. So each job also runs in a cgroup v2 of
its own (`/sys/fs/cgroup/the-board-queue/<job id>`) with `memory.max` set to its budget times `hardLimitFactor`, no swap, and
`memory.oom.group`, so the kernel kills the job and everything it started the moment it crosses the limit. One more limit
holds all jobs together to `totalBudgetPercent` of the RAM. The job's processes also get `oom_score_adj` 800: if the host
runs out of memory anyway, the kernel picks them first and not the OpenCode servers. A job the kernel killed is reported as
over budget, with the hard limit in the message.

It needs Linux with cgroup v2, the memory controller, and permission to make folders there (root, or a cgroup the user
owns). Where that is missing the queue says so once an hour in `wake.log` and runs the job with the poll alone. A command that
starts a daemon outside its own process tree, such as a Nix daemon or a container engine, is not limited for that part.

A timeout sends `SIGTERM` and then, 5 seconds later, `SIGKILL` to the job's whole process group.

### On Windows

Commands run in Git Bash, found from the `git` on the `PATH` or in Git's usual folders. Set the environment variable
`THE_BOARD_BASH` to a `bash.exe` to use another one. Each job runs in a job object, which holds everything the job starts:

- It has a below-normal priority and the limit of `hardLimit`. Windows refuses memory past that limit, so the program ends
  with an error of its own, and the job is reported as over budget.
- `totalBudgetPercent` caps each job's limit and what the queue starts at once. There is no kernel limit for all jobs together.
- A cancel, a timeout or a job over its budget ends all of its processes at once.

## Nix

If you keep a Nix environment per project, queued commands run inside it.

| Option      | Default          | Meaning                                                                                  |
| ----------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `nix`       | `true`           | Look for a per-project Nix file. `false` always runs commands directly.                  |
| `nixEnvDir` | `~/environments` | Directory searched for `<project folder name>.nix`. With no such file, nothing changes.  |

A project in `~/code/api` with `~/environments/api.nix` has its commands run as
`nix-shell ~/environments/api.nix --run '<command>'`.

## Two servers on one machine

Servers that share a `logDir` share one queue, and only one of them runs it: the one that holds `queue.lock`. The
other shows the same jobs on its board, but `run_queued` and `queue_cancel` fail there with a message that names the
owner. When the owner stops, the other takes the lock within a second, and runs the jobs and sends the results the
owner left. A lock left by a crash is found by its pid and replaced. To give two servers separate queues, set a
different `logDir` for each.

## Files the plugin writes

| Where                                      | What                                                        |
| ------------------------------------------ | ----------------------------------------------------------- |
| OpenCode plugin storage                    | Tasks, PRs, questions and agent names, per project.         |
| `<logDir>/state.json`                      | Queued and running jobs, recent results, undelivered wakes. |
| `<logDir>/queue.lock`                      | The pid of the server that runs the queue (see below).      |
| `<logDir>/<time>-<id>.log` and `.exit`     | A job's output and exit code.                               |
