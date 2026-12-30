import { weightNote } from "../advice.js"
import { loopScript, quote, type Weight } from "../queue.js"
import { WINDOWS } from "../windows.js"
import { requireCapital, text, type Editor, type Services } from "./context.js"

export function registerQueueTools(editor: Editor, { ctx, queue, projectID, envFile, sessionInfo }: Services) {
  editor.add({
    name: "run_queued",
    options: { codemode: false },
    description: [
      "Run a shell command through the host's command queue. ALWAYS use this, never bash, for tests, builds,",
      "QEMU runs, `just` targets, cargo, and any command that takes more than a few seconds or much memory.",
      "The queue runs a limited number of commands at once, waits for free memory, applies a timeout, runs the",
      "command at low priority inside the project's Nix environment, and kills only its own process group.",
      "It returns at once with the job's id and never blocks the session: the command waits for its turn in the queue,",
      "and when it finishes, its exit code and the tail of its output arrive as a new message (the full log is on disk).",
      "So after calling it, keep working on anything that does not depend on the result, then end your turn; do not poll for it,",
      "and do not run it again. The queue survives server restarts, and the result is still delivered.",
      "A job keeps running until it exits or times out, so when something replaces it (a newer watcher, a new push,",
      "a corrected command, work you no longer need), cancel the old one with queue_cancel.",
      "Never use it for processes that never end on their own (dev servers, `tail -f`): start those with the shell tool's background option.",
      'Watchers that end when what they watch is done (waiting for CI, a PR merge, a file) use weight "watch":',
      "they cost no queue capacity and start at once instead of waiting behind other jobs, so they cannot block real work.",
      "Do not write a polling loop: give `command` as a single check and set `intervalSec`. The queue runs the check every interval:",
      "exit 0 means the condition is met and the watcher finishes, exit 1 means not yet and the queue checks again, any other exit code is an error and stops the watcher.",
      "Set `timeoutSec` to fit the wait. Stop a job you no longer need with queue_cancel.",
      'Use weight "heavy" for QEMU, full builds, `just test`, `lint_all`; "light" for everything else; "watch" for watchers.',
      "Light commands run beside a heavy one and start ahead of a heavy one that is waiting for room, so a small command is never held up by a big one; two heavy commands run one after the other.",
      "Each weight has a memory budget (measured across the whole process tree). A command that goes over its",
      "budget is killed and the result says WRONG TIER: then run it again with the heavier weight.",
      "Choose the weight on purpose: a heavy command holds most of the machine's memory and makes the others wait, so do not queue as heavy what does not need it, and a light command that needs more is killed.",
      'When a command succeeds, the result ends with "Weight For Next Time", measured from the memory it really used: the next time you queue that same command, use that weight, not the one you used before.',
      "The queue remembers it, and when you queue a command it has run before with another weight than it advises, this tool's answer says so: take that note and use the weight it names.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        command: { type: "string", description: WINDOWS ? "Shell command, run with bash -c in Git Bash. Write paths with forward slashes, such as C:/Users/me, and start PowerShell yourself with pwsh -Command." : "Shell command, run with bash -c." },
        description: {
          type: "string",
          description: "Short label shown on the board's queue: 2 to 5 words, at most 40 characters, on a single line that does not wrap. Must start with a capital letter.",
        },
        weight: {
          enum: ["light", "heavy", "watch"],
          description:
            'The memory class. "light" for most commands, "heavy" for builds, full test runs and emulators, "watch" for watchers. When this exact command has run before, use the weight its result gave under "Weight For Next Time": it is measured, a guess is not.',
        },
        workdir: { type: "string", description: "Directory to run in. Defaults to this session's directory." },
        timeoutSec: { type: "number", description: "Kill after this many seconds. Capped by the queue." },
        intervalSec: {
          type: "number",
          description:
            "Makes this a watcher: the queue runs `command` again every this many seconds, so you do not write a loop. The command is a single check that exits 0 when the condition is met (the watcher finishes), 1 when it is not met yet (the queue waits and checks again), and any other code on an error (the watcher stops and reports it). At least 1.",
        },
      },
      required: ["command", "description", "weight"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as {
        command: string
        description: string
        weight: Weight
        workdir?: string
        timeoutSec?: number
        intervalSec?: number
      }
      requireCapital("description", args.description)
      const session = await sessionInfo(context.sessionID)
      const cwd = args.workdir ?? session?.directory ?? ctx.location.directory
      const script = args.intervalSec === undefined ? args.command : loopScript(args.command, args.intervalSec)
      const wrapped = envFile ? `nix-shell --extra-experimental-features flakes ${quote(envFile)} --run ${quote(script)}` : script
      const job = {
        command: args.command,
        wrapped,
        description: args.description,
        weight: args.weight,
        cwd,
        sessionID: context.sessionID,
        projectID,
        timeoutSec: args.timeoutSec,
      }
      // An earlier run of this exact command may have shown that it fits another weight. The agent hears it now, while it is still
      // choosing weights for this command, rather than only in a result it may not read again.
      const note = weightNote(args.weight, queue.learnedWeight(projectID, args.command, cwd))
      const id = queue.runInBackground(job)
      const long = args.description.length > 40 ? `\n(note: the description is ${args.description.length} characters; next time keep it to at most 40, 2 to 5 words.)` : ""
      return text(
        `Queued as ${id}. The session is not blocked: keep working on anything that does not depend on it, then end your turn; the result arrives as a new message when it finishes. Do not run it again or poll for it. It keeps running until it exits or times out, so if something replaces it, cancel it with queue_cancel ${id}.` + long + (note ? `\n${note}` : ""),
      )
    },
  })

  editor.add({
    name: "queue_cancel",
    options: { codemode: false },
    description:
      "Cancel a command in the queue by its id (for example q14, shown by queue_status and returned by run_queued). A waiting job is removed; a running one is killed. Use it to stop a job or watcher you no longer need.",
    input: {
      type: "object",
      properties: { id: { type: "string", description: "Id of the queued command, such as q14." } },
      required: ["id"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const id = (input as { id: string }).id.trim()
      const outcome = queue.stop(id, projectID)
      if (outcome === "unknown") return text(`No queued or running command "${id}" in this project.`)
      return text(outcome === "dropped" ? `Removed ${id} from the queue.` : `Killing ${id}. It will report as cancelled.`)
    },
  })

  editor.add({
    name: "queue_status",
    options: { codemode: false },
    description:
      "Show running and waiting jobs in the command queue, with how long each has run and how long until its timeout, the last finished jobs, and the host's free memory. Pass `mine: true` to list only the jobs you started, for example to find watchers you left running.",
    input: {
      type: "object",
      properties: {
        mine: { type: "boolean", description: "Only list the jobs started by this session. Default false: every job in the project." },
      },
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const mine = (input as { mine?: boolean }).mine === true
      const s = queue.snapshot(projectID)
      const d = queue.details(projectID, mine ? context.sessionID : undefined)
      const span = (sec: number) => (sec < 90 ? `${sec}s` : sec < 5400 ? `${Math.round(sec / 60)}m` : `${Math.round(sec / 3600)}h`)
      const jobs = d.jobs.map(
        (j) =>
          `${j.id} [${j.state}/${j.weight}] ${j.description} (${j.cwd}) ${j.paused ? "PAUSED (no user action for a while; resumes on the next one)" : j.state === "queued" ? "waiting" : "running"} ${span(j.elapsedSec)}${j.timeoutLeftSec === null || j.paused ? "" : j.pausable ? `, pauses in ${span(j.timeoutLeftSec)} without user action` : `, times out in ${span(j.timeoutLeftSec)}`}`,
      )
      const recent = d.recent.map(
        (r) => `${r.id} ${r.timedOut ? "timed out" : r.cancelled ? "cancelled" : r.exitCode === 0 ? "ok" : `failed (exit ${r.exitCode})`} ${r.description}, ${span(r.agoSec)} ago`,
      )
      return text(
        [
          `load ${s.used}/${s.capacity}, CPU ${s.cpuPercent}%, RAM ${s.memPercent}% (${s.freeMemoryMb} MB free)`,
          mine ? "Showing only the jobs of this session." : "",
          ...(jobs.length ? jobs : ["No queued or running jobs."]),
          ...(recent.length ? ["Recently finished:", ...recent] : []),
        ]
          .filter(Boolean)
          .join("\n"),
      )
    },
  })
}
