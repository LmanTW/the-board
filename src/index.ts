import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { projectEnvFile, queueSingleton } from "./queue.js"
import { ToolTracker } from "./busy.js"
import { RAW_PR_MESSAGE, TOKEN_MESSAGE, rawPrCommand, readsToken } from "./guard.js"
import { createSyncPr } from "./tools/sync.js"
import { PrWatchers, SnapshotStore } from "./pr-watchers.js"
import { registerAskTool } from "./tools/ask.js"
import { registerAgentTools, registerDispatchTool } from "./tools/agents.js"
import { registerPrTools } from "./tools/pr.js"
import { registerQueueTools } from "./tools/queue.js"
import { registerTaskTools } from "./tools/tasks.js"
import type { BoardOptions, Services } from "./tools/context.js"
import { NameStore } from "./names.js"
import { QuestionStore, wakeText } from "./questions.js"
import { TheBoard } from "./rpc.js"
import { STATES } from "./states.js"
import { BoardStore } from "./store.js"
import { buildAgents, runningJobs, turnEnded, type SessionTimes } from "./agents.js"
import { diffParts } from "./sync-server.js"
import { splitSnapshot } from "./sync.js"
import { TaskStore, deletionScope, normalizeTaskId, roadmapReminder, staleTasks } from "./tasks.js"
import { installBoardRoute } from "./web/serve-hook.js"
import { accountStoreSingleton } from "./forge/accounts.js"
import { gitOrigin, verifyToken } from "./forge.js"
import { accountOfProject, accountsForProjects, cachedOrigins } from "./forge/project-accounts.js"
import { isAbsolute } from "node:path"
import { existsSync } from "node:fs"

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
    const accounts = accountStoreSingleton()
    // A PR is read and written as an account of its host: the one this project was pinned to, else the host's default.
    const forge = { accounts, projectID }
    const store = new BoardStore(ctx.storage, `board/${projectID}`)
    const questions = new QuestionStore(ctx.storage, `questions/${projectID}`)
    const tasks = new TaskStore(ctx.storage, `tasks/${projectID}`)
    const names = new NameStore(ctx.storage, `names/${projectID}`)
    const envFile = options.nix === false ? undefined : projectEnvFile(ctx.location.project.canonical, options.nixEnvDir)

    const sessionInfo = async (sessionID: string) =>
      (await ctx.session.get({ sessionID }).catch(() => undefined)) as Awaited<ReturnType<Services["sessionInfo"]>>

    // When each named session last did something. The board asks every 5 seconds, so a short cache keeps it to one
    // lookup per session per few seconds however many boards are open.
    const timesCache = new Map<string, { at: number; value: SessionTimes | null | undefined }>()
    const sessionTimes = async (sessionID: string) => {
      const cached = timesCache.get(sessionID)
      if (cached && Date.now() - cached.at < 4_000) return cached.value
      let value: SessionTimes | null | undefined
      try {
        value = ((await ctx.session.get({ sessionID })) as { time?: SessionTimes }).time ?? {}
      } catch (error) {
        value = /not.?found/i.test(`${(error as { _tag?: string })?._tag ?? ""} ${error instanceof Error ? error.message : ""}`) ? null : undefined
      }
      timesCache.set(sessionID, { at: Date.now(), value })
      return value
    }

    // Each folder's git remote is read at most once a minute: the project switcher asks about every project each time it opens.
    const originOf = cachedOrigins(gitOrigin)

    const board = async () => {
      const named = await names.all()
      const [allTasks, entries] = await Promise.all([tasks.list(), store.list()])
      const queueSnapshot = queue.snapshot(projectID)
      const times: Record<string, SessionTimes | null | undefined> = {}
      await Promise.all(Object.keys(named).map(async (id) => void (times[id] = await sessionTimes(id))))
      return {
        states: STATES.map((s) => ({ ...s })),
        entries: entries.map((e) => ({ ...e, agent: (e.sessionID && named[e.sessionID]) || null })),
        tasks: allTasks.map((t) => ({ ...t, agent: t.archived ? null : (t.sessionID && named[t.sessionID]) || null })),
        questions: await questions.list(),
        agents: buildAgents({ names: named, tasks: allTasks, entries, times, running: runningJobs(queueSnapshot.jobs), now: Date.now() }),
        account: await accountOfProject({ accounts, projectID, directory: ctx.location.directory, originOf, gitlabHosts: options.gitlabHosts }),
        queue: {
          ...queueSnapshot,
          jobs: queueSnapshot.jobs.map((j) => ({ ...j, agent: named[j.sessionID] || null })),
          recent: queueSnapshot.recent.map((r) => ({ ...r, agent: (r.sessionID && named[r.sessionID]) || null })),
        },
      }
    }

    const registration = await ctx.rpc.register(TheBoard, {
      list: () => board(),
      // Only what the caller asked for and does not already hold, so a reload that changes nothing sends almost nothing.
      sync: async (input) => {
        const { have, want } = input as { have: Record<string, string>; want: string[] }
        return diffParts(splitSnapshot(await board()), have ?? {}, want ?? [])
      },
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
        for (const entry of prs) await store.remove(entry.url)
        if (!(await tasks.remove(id, { force: true }))) throw new Error(`unknown task "${id}"`)
        notify()
        return {}
      },
      accounts: async () => ({ accounts: accounts.list(projectID) }),
      addAccount: async (input) => {
        const { kind, host, token } = input as { kind: "github" | "gitlab"; host: string; token: string }
        const clean = host.trim().toLowerCase()
        // The host says who the token belongs to, or refuses it: a token that does not work is never saved.
        const login = await verifyToken(kind, clean, token.trim())
        return { id: accounts.add({ kind, host: clean, login, token }), login }
      },
      projectAccounts: async (input) => {
        const { projects } = input as { projects: { id: string; directory: string }[] }
        // Only folders that exist are asked about: git runs in them, and nothing else is read.
        const known = projects.filter((p) => isAbsolute(p.directory) && existsSync(p.directory)).slice(0, 200)
        return { rows: await accountsForProjects({ accounts, projects: known, originOf, gitlabHosts: options.gitlabHosts }) }
      },
      removeAccount: async (input) => {
        accounts.remove((input as { id: string }).id)
        return {}
      },
      setDefaultAccount: async (input) => {
        accounts.setDefault((input as { id: string }).id)
        return {}
      },
      pinAccount: async (input) => {
        const { id, host } = input as { id: string; host?: string }
        accounts.pin(projectID, id || null, host)
        return {}
      },
      importable: async (input) => {
        const { kind, host } = input as { kind: "github" | "gitlab"; host: string }
        return { available: !!(await accounts.importable(host.trim().toLowerCase(), kind)) }
      },
      importAccount: async (input) => {
        const { kind, host } = input as { kind: "github" | "gitlab"; host: string }
        const clean = host.trim().toLowerCase()
        const token = await accounts.importable(clean, kind)
        if (!token) throw new Error(`There is no gh or glab login for ${clean} to import.`)
        const login = await verifyToken(kind, clean, token)
        return { id: accounts.add({ kind, host: clean, login, token }), login }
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
    // An account added, removed or refused refreshes every open board of this project.
    const stopAccounts = accounts.onChange(notify)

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
      if (inToolCall(sessionID)) {
        // A tool call whose end event never came (the turn was interrupted, or the tool failed in a way that skipped the hook) would keep a
        // session unreachable for ten minutes. OpenCode knows better: when it says the turn has ended, no tool is running.
        const time = ((await ctx.session.get({ sessionID }).catch(() => undefined)) as { time?: SessionTimes } | undefined)?.time
        if (!turnEnded(time) || tracker.clear(sessionID) === 0) throw new Error("the session is still in a tool call")
      }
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

    const syncPr = createSyncPr({ store, tasks, notify, forge })
    // Every PR on the board is watched until it is merged or closed (see pr-watchers.ts). What happens to it is delivered
    // through the queue, which merges everything for one session into one prompt.
    const snapshots = new SnapshotStore(ctx.storage, `pr-snapshots/${projectID}`)
    const prWatchers = new PrWatchers({
      forge,
      entries: () => store.list(),
      snapshots,
      deliver: (item) => queue.deliver({ ...item, projectID }),
      sync: (url, sessionID) => syncPr(url, sessionID, { optional: true }),
      notify,
    })
    // Jobs of the old design, restored from the queue's state file: the PR watcher has taken over, so they just stop.
    queue.stopTagged(projectID, (tag) => tag.kind === "pr-watch")
    prWatchers.start()

    const rawGuards = await Promise.all([
      ctx.tool.hook("execute.before", (event) => {
        const command = (event.input as { command?: unknown } | undefined)?.command
        if (typeof command === "string" && rawPrCommand(command)) throw new Error(RAW_PR_MESSAGE)
        if (typeof command === "string" && readsToken(command)) throw new Error(TOKEN_MESSAGE)
      }),
      ctx.shell.hook("create.before", (event) => {
        if (rawPrCommand(event.command)) throw new Error(RAW_PR_MESSAGE)
        if (readsToken(event.command)) throw new Error(TOKEN_MESSAGE)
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

    const services: Services = { ctx, forge, options, projectID, queue, store, questions, tasks, names, envFile, notify, sessionInfo }
    await ctx.tool.transform((editor) => {
      registerTaskTools(editor, services)
      registerPrTools(editor, services, syncPr, prWatchers)
      registerAskTool(editor, services)
      registerQueueTools(editor, services)
      registerAgentTools(editor, services)
      registerDispatchTool(editor, services)
    })

    // The web board, on the port this server already listens on (see web/serve-hook.ts). `web: false` turns it off.
    const boardRoute = options.web === false ? undefined : installBoardRoute({ dir: fileURLToPath(new URL("../web/", import.meta.url)) })

    return () => {
      boardRoute?.dispose()
      clearInterval(retry)
      prWatchers.stop()
      userActive.abort()
      for (const guard of rawGuards) void guard.dispose()
      void rules?.dispose()
      for (const hook of toolTracking) void hook.dispose()
      void naming?.dispose()
      void keepName?.dispose()
      queue.listeners.delete(notify)
      stopAccounts()
      detach()
      void registration.dispose()
    }
  },
})
