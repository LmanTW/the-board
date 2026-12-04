import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { projectEnvFile, queueSingleton } from "./queue.js"
import { parsePr, prInfo } from "./github.js"
import { ToolTracker } from "./busy.js"
import { RAW_PR_MESSAGE, rawPrCommand } from "./guard.js"
import { watchMessage } from "./watch-rules.js"
import { createSyncPr, withAuto } from "./tools/sync.js"
import { createStartWatch, nextWatch } from "./tools/watcher.js"
import { registerAskTool } from "./tools/ask.js"
import { registerPrTools } from "./tools/pr.js"
import { registerQueueTools } from "./tools/queue.js"
import { registerTaskTools } from "./tools/tasks.js"
import type { BoardOptions, Services } from "./tools/context.js"
import { NameStore } from "./names.js"
import { QuestionStore, wakeText } from "./questions.js"
import { TheBoard } from "./rpc.js"
import { STATES } from "./states.js"
import { BoardStore } from "./store.js"
import { TaskStore, deletionScope, normalizeTaskId, roadmapReminder, staleTasks } from "./tasks.js"
import { installBoardRoute } from "./web/serve-hook.js"

// The board's rules live in AGENTS.md, the same file an agent reads in the repository. OpenCode
// loads a project's AGENTS.md by itself, so the context hook below injects ours only when the
// request does not already carry it; that keeps the rules in the cached system prefix once.
const AGENTS_MARKER = "<!-- the-board:instructions -->"
const AGENTS = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")

export default Plugin.define({
  id: "the-board",
  async setup(ctx) {
    const options = ctx.options as BoardOptions
    const projectID = ctx.location.project.id
    const queue = queueSingleton(options)
    const store = new BoardStore(ctx.storage, `board/${projectID}`)
    const questions = new QuestionStore(ctx.storage, `questions/${projectID}`)
    const tasks = new TaskStore(ctx.storage, `tasks/${projectID}`)
    const names = new NameStore(ctx.storage, `names/${projectID}`)
    const envFile = options.nix === false ? undefined : projectEnvFile(ctx.location.project.canonical, options.nixEnvDir)

    const sessionInfo = async (sessionID: string) =>
      (await ctx.session.get({ sessionID }).catch(() => undefined)) as { title?: string; directory?: string } | undefined

    const registration = await ctx.rpc.register(TheBoard, {
      list: async () => ({
        states: STATES.map((s) => ({ ...s })),
        entries: await store.list(),
        tasks: await (async () => {
          const named = await names.all()
          return (await tasks.list()).map((t) => ({ ...t, agent: t.archived ? null : (t.sessionID && named[t.sessionID]) || null }))
        })(),
        questions: await questions.list(),
        queue: queue.snapshot(projectID),
      }),
      remove: async (input) => {
        await store.remove((input as { url: string }).url)
        notify()
        return {}
      },
      answer: async (input) => {
        const { id, answer } = input as { id: string; answer: string }
        const closed = await questions.close(id, { status: "answered", answer })
        notify()
        if (closed) await deliver(closed.question.id)
        return {}
      },
      clear: async () => {
        const counts = { questions: await questions.clear(), prs: await store.clear(), tasks: await tasks.clear() }
        notify()
        return counts
      },
      archive: async (input) => {
        await tasks.archive((input as { id: string }).id)
        notify()
        return {}
      },
      // The human's delete: unlike task_remove it also takes active tasks, their subtasks and their PR rows. The PRs
      // stay open on GitHub; only the board forgets them, and their watchers stop.
      deleteTask: async (input) => {
        const id = normalizeTaskId((input as { id: string }).id)
        const { prs } = deletionScope(await tasks.list(), await store.list(), id)
        const urls = new Set(prs.map((e) => parsePr(e.url).url))
        queue.stopTagged(projectID, (tag) => tag.kind === "pr-watch" && urls.has(tag.url))
        for (const entry of prs) await store.remove(entry.url)
        if (!(await tasks.remove(id, { force: true }))) throw new Error(`unknown task "${id}"`)
        notify()
        return {}
      },
      dismiss: async (input) => {
        const closed = await questions.close((input as { id: string }).id, { status: "dismissed" })
        notify()
        if (closed) await deliver(closed.question.id)
        return {}
      },
      btw: async (input) => {
        const { id, text: ask } = input as { id: string; text: string }
        const question = await questions.get(id)
        if (!question) return {}
        await questions.addMessage(id, { role: "user", text: ask, at: Date.now() })
        await questions.setThinking(id, true)
        notify()
        const history = question.thread
          .slice(0, -1)
          .map((m) => `${m.role === "user" ? "Human" : "You"}: ${m.text}`)
          .join("\n")
        const prompt = [
          "You asked the human the question below and are waiting for their answer.",
          "The human asks a side question about it. Answer it briefly and concretely, and do not change any files.",
          "",
          `Your question: ${question.question}`,
          question.options.length ? `Options: ${question.options.map((o) => o.label).join(" | ")}` : "",
          `Context you gave: ${question.context || "(none)"}`,
          history ? `\nSide conversation so far:\n${history}` : "",
          `\nHuman's side question: ${ask}`,
        ]
          .filter(Boolean)
          .join("\n")
        try {
          const reply = await ctx.session.generate({ sessionID: question.sessionID, prompt })
          await questions.addMessage(id, { role: "assistant", text: reply.text, at: Date.now() })
        } catch (error) {
          await questions.addMessage(id, {
            role: "assistant",
            text: `Could not ask the agent: ${error instanceof Error ? error.message : String(error)}`,
            at: Date.now(),
          })
        } finally {
          await questions.setThinking(id, false)
          notify()
        }
        return {}
      },
    })
    const notify = () => void registration.events.emit("updated", {})
    queue.listeners.add(notify)

    const tracker = new ToolTracker()
    const inToolCall = (sessionID: string) => tracker.busy(sessionID)
    const toolTracking = await Promise.all([
      ctx.tool.hook("execute.before", (event) => {
        const command = (event.input as { command?: unknown } | undefined)?.command
        if (typeof command === "string" && rawPrCommand(command)) return
        tracker.begin(event.id, event.sessionID, event.tool)
      }),
      ctx.tool.hook("execute.after", (event) => {
        tracker.end(event.id)
        if (inToolCall(event.sessionID)) return
        setTimeout(() => {
          if (inToolCall(event.sessionID)) return
          queue.retry()
          void redeliver()
        }, 500).unref?.()
      }),
    ]).catch(() => [])

    // An answer goes through the queue's batching, so it is one prompt with any command results that finish with it.
    const deliver = async (id: string) => {
      const question = await questions.get(id)
      if (!question || question.delivered) return
      queue.deliverLater({
        id: `question:${question.id}`,
        projectID,
        sessionID: question.sessionID,
        text: wakeText(question),
        done: async () => {
          await questions.markDelivered(question.id)
          notify()
        },
      })
    }
    const redeliver = async () => {
      for (const question of await questions.undelivered()) await deliver(question.id)
    }
    void redeliver()
    const retry = setInterval(() => void redeliver(), 30_000)
    retry.unref?.()

    // Reminders ride on a wake-up: the agent is about to start a turn anyway, so one prompt carries the news and what
    // it should do about the roadmap. A task is raised again only after another stale period.
    const STALE_TASK_MS = 4 * 60 * 60 * 1000
    const reminded = new Map<string, number>()
    const reminders = async (sessionID: string) => {
      const now = Date.now()
      const stale = staleTasks(await tasks.list(), sessionID, now, STALE_TASK_MS).filter((t) => now - (reminded.get(t.id) ?? 0) > STALE_TASK_MS)
      return { text: roadmapReminder(stale, now), mark: () => stale.forEach((t) => reminded.set(t.id, now)) }
    }

    const detach = queue.attach(projectID, async (sessionID, message) => {
      if (inToolCall(sessionID)) throw new Error("the session is still in a tool call")
      const reminder = await reminders(sessionID).catch(() => ({ text: undefined, mark: () => {} }))
      await ctx.session.prompt({
        sessionID,
        text: reminder.text ? `${message}\n\n---\n\n${reminder.text}` : message,
        metadata: { source: "the-board", kind: "wake" },
        delivery: "steer",
        resume: true,
      })
      reminder.mark()
    })

    const userActive = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.inbox.enqueued"], signal: userActive.signal })) {
          const item = (event as { data?: { item?: { type?: string; payload?: { metadata?: { source?: unknown } } } } }).data?.item
          if (item?.type !== "user") continue
          if (item.payload?.metadata?.source === "the-board") continue
          queue.activity()
        }
      } catch {}
    })()

    const syncPr = createSyncPr({ store, tasks, notify })
    const startWatch = createStartWatch({ ctx, queue, projectID, sessionInfo }, syncPr)

    const detachFinish = queue.onFinish(projectID, async (job, result) => {
      if (job.tag.kind !== "pr-watch") return
      if (result.cancelled) return null
      const synced = await syncPr(job.tag.url, job.sessionID, { optional: true }).catch(() => undefined)
      if (!synced) return
      const ended = result.timedOut ? "timeout" : result.lost || result.exitCode === null ? "lost" : result.exitCode !== 0 ? "lost" : undefined
      const message = withAuto(watchMessage(job.tag.watch ?? "ci", synced.info, synced.state, Math.round(result.ranMs / 60000), ended), synced)
      // An approval is the one hand-off that needs no decision: start the next watcher for the agent.
      if (!ended && job.tag.watch === "review" && synced.info.review === "APPROVED") {
        const next = nextWatch(synced.info)
        const started = next ? await startWatch(job.tag.url, next, job.sessionID).catch(() => undefined) : undefined
        if (started?.status === "started") return `${message}\n\nThe ${next} watcher was started for you (${started.id}). Do not start it again.`
      }
      return message
    })

    const rawGuards = await Promise.all([
      ctx.tool.hook("execute.before", (event) => {
        const command = (event.input as { command?: unknown } | undefined)?.command
        if (typeof command === "string" && rawPrCommand(command)) throw new Error(RAW_PR_MESSAGE)
      }),
      ctx.shell.hook("create.before", (event) => {
        if (rawPrCommand(event.command)) throw new Error(RAW_PR_MESSAGE)
      }),
    ])

    const within = <T,>(ms: number, work: Promise<T>) =>
      Promise.race([work, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())])

    // The roadmap is never injected into the request. It used to be, and every change to it cost a
    // full prompt-cache rewrite of the whole conversation (see token-burn). The agent calls
    // task_list when it needs the roadmap instead.
    //
    // The rules are injected from AGENTS.md, unless OpenCode already loaded that file as a project
    // instruction (which it does when the project is this plugin's own repository).
    const rules =
      options.context === false
        ? undefined
        : await ctx.session.hook("context", (event) => {
            if (event.system.some((part) => part.text.includes(AGENTS_MARKER))) return
            event.system.push({ type: "text", text: AGENTS })
          })

    // A PR with no watcher running would never tell its agent that it moved on, and agents that only
    // say they will start one do not. So the board starts it: the review watcher until the PR is
    // approved, then CI, then the merge. This runs when a session goes idle and, because that hook
    // does not run after an interrupted or failed turn, on a timer for every PR on the board.
    const ensuring = new Set<string>()
    const blockedUntil = new Map<string, number>()
    const ensureWatch = async (entry: { url: string; sessionID: string | null }) => {
      if (!entry.sessionID) return
      const url = parsePr(entry.url).url
      if (ensuring.has(url) || (blockedUntil.get(url) ?? 0) > Date.now()) return
      if (queue.watching(projectID).some((t) => t.kind === "pr-watch" && t.url === url)) return
      ensuring.add(url)
      try {
        const next = nextWatch(await prInfo(url))
        const started = next ? await startWatch(url, next, entry.sessionID) : undefined
        if (started?.status !== "started") blockedUntil.set(url, Date.now() + 5 * 60_000)
      } finally {
        ensuring.delete(url)
      }
    }
    const sweep = async () => {
      for (const entry of await store.list()) await ensureWatch(entry).catch(() => undefined)
    }
    const sweeper = setInterval(() => void sweep().catch(() => undefined), 60_000)
    sweeper.unref?.()
    setTimeout(() => void sweep().catch(() => undefined), 5_000).unref?.()
    const idle = await ctx.session
      .hook("experimental.idle", async (event) => {
        blockedUntil.clear()
        await within(2000, (async () => {
          for (const entry of (await store.list()).filter((e) => e.sessionID === event.sessionID)) await ensureWatch(entry)
        })().catch(() => undefined))
      })
      .catch(() => undefined)

    const sessionExists = async (sessionID: string) => {
      try {
        await ctx.session.get({ sessionID })
        return true
      } catch (error) {
        return !/not.?found/i.test(`${(error as { _tag?: string; name?: string })?._tag ?? ""} ${(error as { name?: string })?.name ?? ""} ${error instanceof Error ? error.message : ""}`)
      }
    }
    const named = new Set<string>()
    const naming = await ctx.session
      .hook("context", (event) => {
        if (named.has(event.sessionID)) return
        named.add(event.sessionID)
        void (async () => {
          const info = (await sessionInfo(event.sessionID)) as { title?: string; parentID?: string } | undefined
          if (!info || info.parentID) return
          const name = await names.assign(event.sessionID, sessionExists)
          if (info.title !== name) await ctx.session.update({ sessionID: event.sessionID, title: name })
        })().catch(() => named.delete(event.sessionID))
      })
      .catch(() => undefined)

    const keepName = await ctx.session
      .hook("title", async (event) => {
        try {
          const name = await within(2000, (async () => {
            const info = (await sessionInfo(event.sessionID)) as { parentID?: string } | undefined
            if (!info || info.parentID) return undefined
            return names.assign(event.sessionID, sessionExists)
          })())
          if (name) event.result = name
        } catch {}
      })
      .catch(() => undefined)

    const services: Services = { ctx, options, projectID, queue, store, questions, tasks, names, envFile, notify, sessionInfo }
    await ctx.tool.transform((editor) => {
      registerTaskTools(editor, services)
      registerPrTools(editor, services, syncPr, startWatch)
      registerAskTool(editor, services)
      registerQueueTools(editor, services)
    })

    // The web board, on the port this server already listens on (see web/serve-hook.ts). `web: false` turns it off.
    const boardRoute = options.web === false ? undefined : installBoardRoute({ dir: fileURLToPath(new URL("../web/", import.meta.url)) })

    return () => {
      boardRoute?.dispose()
      clearInterval(retry)
      clearInterval(sweeper)
      userActive.abort()
      detachFinish()
      for (const guard of rawGuards) void guard.dispose()
      void rules?.dispose()
      void idle?.dispose()
      for (const hook of toolTracking) void hook.dispose()
      void naming?.dispose()
      void keepName?.dispose()
      queue.listeners.delete(notify)
      detach()
      void registration.dispose()
    }
  },
})
