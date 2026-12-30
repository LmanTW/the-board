/** @jsxImportSource @opentui/solid */
import { RGBA } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { emptySnapshot, shareStructure, type Snapshot } from "../board.js"
import { countsOf } from "../sync.js"
import { createAccounts } from "./accounts.js"
import { fitStart } from "./fit.js"
import type { ProjectChoice } from "./host.js"
import { projectAccountLabel } from "./project-accounts.js"
import { NO_ACCOUNT } from "./project-accounts.js"
import { buildRoadmap } from "../roadmap.js"
import { isActive, lastSeen } from "../agents.js"
import { canArchive, deletionScope, TASK_STATUSES, type Task } from "../tasks.js"
import type { BoardHost } from "./host.js"

type Tone = "success" | "warning" | "danger" | "neutral"
type Tab = "prs" | "questions" | "roadmap" | "agents"

const TABS: { id: Tab; label: string; key: string }[] = [
  { id: "prs", label: "PRs", key: "1" },
  { id: "questions", label: "Questions", key: "2" },
  { id: "roadmap", label: "Roadmap", key: "3" },
  { id: "agents", label: "Agents", key: "4" },
]

const [now, setNow] = createSignal(Date.now())

const age = (at: number) => {
  const s = Math.max(0, Math.round((now() - at) / 1000))
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** What the project dialog resolves with when its Accounts action is picked. Not a path, so it cannot be a project. */
const ACCOUNTS = "\0accounts"

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The board: PRs, questions, roadmap and the queue. It only talks to the program around it through `host`. */
export function Board(props: { host: BoardHost }) {
  const host = props.host
  const api = host.api
  const theme = host.theme
  // A phone has about 35 columns. Labels never wrap there: a label that does not fit ends in an ellipsis, and only prose wraps.
  const narrow = () => host.columns() < 70
  // On a touch screen a selected row looks like a hovered one, and nothing is hovered: it shows only once a key has moved it.
  const [keyed, setKeyed] = createSignal(false)
  const lit = (selected: boolean) => selected && (!host.touch() || keyed())
  const [snapshot, setSnapshot] = createSignal<Snapshot>(emptySnapshot)
  const snapTasks = createMemo(() => snapshot().tasks)
  const snapEntries = createMemo(() => snapshot().entries)
  const snapQuestions = createMemo(() => snapshot().questions)
  const snapStates = createMemo(() => snapshot().states)
  const snapAgents = createMemo(() => snapshot().agents)
  const snapQueue = createMemo(() => snapshot().queue)
  const [tab, setTab] = createSignal<Tab>("prs")
  const [selectedTask, setSelectedTask] = createSignal<string | undefined>()
  const [selectedPr, setSelectedPr] = createSignal<string | undefined>()

  let latest = 0
  let lastLoad = 0
  let inFlight = false
  let again = false
  let unsubscribe: (() => void) | undefined
  const subscribe = () => {
    unsubscribe?.()
    unsubscribe = api.onUpdated(load)
  }
  // A board nobody looks at does not ask the server for anything: the change is remembered and loaded when it is shown again.
  const hidden = () => host.visible?.() === false
  const load = () => {
    if (hidden()) return
    // One request at a time: what arrives while one is out is a single request after it, however many events came.
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    again = false
    lastLoad = Date.now()
    const ticket = ++latest
    // Only what the open tab shows is loaded (and what every tab shows); a tab that is opened loads its own part then.
    void api
      .list(tab())
      .then((next) => {
        if (ticket === latest) setSnapshot((previous) => shareStructure(previous, next))
      })
      .catch(() => {
        if (ticket === latest) subscribe()
      })
      .finally(() => {
        inFlight = false
        if (again) load()
      })
  }
  createEffect(
    on(
      () => host.directory(),
      () => {
        // The last board of this project, if the host kept one, is shown at once and replaced when the fresh one arrives.
        setSnapshot(api.cached?.(host.directory()) ?? emptySnapshot)
        setSelectedTask(undefined)
        subscribe()
        // A request still out is for the project that was left: the new one gets its own.
        inFlight = false
        load()
      },
    ),
  )
  // A tab that is opened loads what it shows, at once. Only the parts the board does not already hold travel.
  createEffect(on(tab, () => load(), { defer: true }))
  createEffect(
    on(
      () => !hidden(),
      (shown) => {
        if (shown) load()
      },
      { defer: true },
    ),
  )
  onCleanup(() => unsubscribe?.())
  // The poll keeps fresh what no event announces: the load figures, and which agents are at work. Events make most loads
  // needless, and a quiet board (nothing queued, not on the Agents tab) is looked at less often.
  const quiet = () => tab() !== "agents" && snapQueue().jobs.length === 0
  const clock = setInterval(() => {
    if (Date.now() - lastLoad >= (quiet() ? 14_000 : 3000)) load()
  }, 5000)
  const ticker = setInterval(() => {
    if (!hidden()) setNow(Date.now())
  }, 1000)
  onCleanup(() => {
    clearInterval(clock)
    clearInterval(ticker)
  })

  const ramp = (urgency: number) => {
    const [from, to, at] =
      urgency < 0.5
        ? [theme.error, theme.warning, urgency / 0.5]
        : [theme.warning, theme.success, (urgency - 0.5) / 0.5]
    const mix = (a: number, b: number) => a + (b - a) * at
    return RGBA.fromValues(mix(from.r, to.r), mix(from.g, to.g), mix(from.b, to.b), 1)
  }
  const treeGray = RGBA.fromValues(0.5, 0.5, 0.5, 1)
  // OpenTUI's scrollbars are dark grey on dark by default; on a light page they need the theme's own.
  const scrollbar = () => (theme.scrollbar ? { trackOptions: { backgroundColor: theme.scrollbar.track, foregroundColor: theme.scrollbar.thumb } } : undefined)
  const color = (tone: Tone | "muted") => {
    if (tone === "muted" || tone === "neutral") return theme.text.muted
    if (tone === "success") return theme.success
    if (tone === "warning") return theme.warning
    return theme.error
  }

  const openSession = (sessionID: string | null, label: string, missing = "The agent must call pr_status once more.") => {
    if (!sessionID) {
      host.toast(`${label} has no session recorded. ${missing}`.trim(), "warning")
      return
    }
    if (host.navigation.isShowingSession(sessionID)) {
      host.toast(`${label} belongs to this session.`)
      host.navigation.releaseFocus()
      return
    }
    try {
      if (host.navigation.openSession(sessionID)) host.navigation.releaseFocus()
      else host.toast("This view cannot open agent sessions.", "warning")
    } catch (error) {
      host.toast(`Could not open the session: ${message(error)}`, "error")
    }
  }

  const revealTask = (id: string) => {
    setTab("roadmap")
    setSelectedTask(id)
    setTimeout(() => {
      const index = roadmapRows().findIndex((row) => row.task.id === id)
      if (index >= 0) (mainScroll as any)?.scrollTo?.(Math.max(0, roadmapLine(index) - 2))
    }, 50)
  }

  const deleteTask = async (task: Task) => {
    const { subtasks, prs } = deletionScope(snapTasks(), snapEntries(), task.id)
    const effects = [
      subtasks.length ? `${subtasks.length} subtask${subtasks.length === 1 ? "" : "s"}` : "",
      prs.length ? `${prs.length} PR${prs.length === 1 ? "" : "s"} on the board (${prs.map((e) => (e.pr ? `#${e.pr}` : "PR")).join(", ")})` : "",
    ].filter(Boolean)
    const choice = await host.dialogs.select<"cancel" | "delete">({
      title: `Delete "${task.title}"?`,
      options: [
        { title: "Cancel", value: "cancel" },
        {
          title: "Delete the task",
          value: "delete",
          description: effects.length ? `also removes ${effects.join(" and ")}; the PRs stay open on their host` : "cannot be undone",
        },
      ],
    })
    if (choice !== "delete") return
    try {
      await api.deleteTask({ id: task.id })
      setSelectedTask(undefined)
      load()
      host.toast(`Deleted "${task.title}".`, "success")
    } catch (error) {
      host.toast(`Could not delete: ${message(error)}`, "error")
    }
  }

  const pickTask = async (task: Task) => {
    const prs = snapEntries().filter((e) => e.task === task.id)
    const archivable = canArchive(snapTasks(), task)
    const choice = await host.dialogs.select<string>({
      title: task.title,
      options: [
        { title: "Copy the title", value: "copy" },
        { title: "Go to the session", value: "session", disabled: !task.sessionID },
        ...(archivable ? [{ title: "Archive the task", value: "archive" }] : []),
        { title: "Delete the task", value: "delete" },
        ...prs.map((e, index) => ({
          title: prs.length === 1 ? "Open the PR" : e.pr ? `Open PR #${e.pr}` : `Open PR ${index + 1}`,
          value: `pr:${e.url}`,
        })),
      ],
    })
    if (choice === "session") openSession(task.sessionID, "This task")
    else if (choice === "copy") {
      if (host.navigation.copy(task.title)) host.toast(`Copied "${task.title}".`, "success")
      else host.toast("Could not copy to the clipboard.", "warning")
    } else if (choice === "delete") await deleteTask(task)
    else if (choice === "archive") {
      try {
        await api.archive({ id: task.id })
        setSelectedTask(undefined)
        load()
        host.toast(`Archived "${task.title}".`, "success")
      } catch (error) {
        host.toast(`Could not archive: ${message(error)}`, "error")
      }
    } else if (choice?.startsWith("pr:")) {
      const entry = prs.find((e) => `pr:${e.url}` === choice)
      if (entry) await pick(entry)
    }
  }

  const pick = async (entry: { url: string; pr: number | null; task: string; title: string; sessionID: string | null }) => {
    const owner = snapTasks().find((t) => t.id === entry.task)
    const choice = await host.dialogs.select<"browser" | "session" | "task">({
      title: `${entry.pr ? `#${entry.pr} ` : ""}${entry.title}`,
      options: [
        { title: "Open the PR in the browser", value: "browser" },
        { title: "Go to the session", value: "session", disabled: !entry.sessionID },
        { title: "Reveal the task", value: "task", disabled: !owner },
      ],
    })
    if (choice === "browser") host.navigation.openUrl(entry.url)
    if (choice === "session") openSession(entry.sessionID, entry.pr ? `PR #${entry.pr}` : "This PR")
    if (choice === "task") revealTask(entry.task)
  }

  const QuestionHeader = (props: { q: { question: string; context: string }; hint: string; flat?: boolean }) => {
    const body = props.q.context.trim() || "The agent gave no context."
    const estimatedLines = body.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0)
    return (
      <box flexDirection="column" flexShrink={0}>
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <text flexGrow={1} flexShrink={1} wrapMode="word" paddingRight={2} fg={theme.text.base}>
            {props.q.question}
          </text>
          <text flexShrink={0} paddingLeft={1} paddingRight={1} fg={color("muted")}>
            {props.hint}
          </text>
        </box>
        <Show
          when={!props.flat && estimatedLines > 12}
          fallback={
            <box marginTop={1} flexShrink={0}>
              <text wrapMode="word" fg={color("muted")}>
                {body}
              </text>
            </box>
          }
        >
          <scrollbox height={12} marginTop={1} flexShrink={0} scrollbarOptions={scrollbar()}>
            <text wrapMode="word" fg={color("muted")}>
              {body}
            </text>
          </scrollbox>
        </Show>
      </box>
    )
  }

  const askText = (q: Parameters<typeof QuestionHeader>[0]["q"], heading: string, placeholder: string) =>
    new Promise<string | undefined>((resolve) => {
      let done = false
      const finish = (value: string | undefined) => {
        if (done) return
        done = true
        host.dialogs.clear()
        resolve(value?.trim() ? value.trim() : undefined)
      }
      let typed = ""
      setDialogKeys(undefined)
      host.dialogs.show(
        () => (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <QuestionHeader q={q} hint="esc" />
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>{heading}</text>
            </box>
            <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexShrink={0}>
              <input
                focused
                textColor={theme.text.base}
                focusedTextColor={theme.text.base}
                placeholderColor={theme.text.muted}
                placeholder={placeholder}
                onInput={(value: string) => (typed = value)}
                onSubmit={(value: string) => finish(value ?? typed)}
              />
            </box>
          </box>
        ),
        () => finish(undefined),
        { size: "large" },
      )
    })

  const Markdown = host.Markdown

  const [busy, setBusy] = createSignal(false)
  type DialogKeys = { up?: () => void; down?: () => void; enter?: () => void }
  const [dialogKeys, setDialogKeys] = createSignal<DialogKeys | undefined>()
  host.commands(() => [
    { id: "the-board.dialog.up", bind: "up", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.up, run: () => void dialogKeys()?.up?.() },
    { id: "the-board.dialog.down", bind: "down", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.down, run: () => void dialogKeys()?.down?.() },
    { id: "the-board.dialog.enter", bind: "return", hidden: true, dialog: true, enabled: () => !!dialogKeys()?.enter, run: () => void dialogKeys()?.enter?.() },
  ])
  // The accounts the board signs in to git hosts with, and which one this project uses on each host.
  const accountsScreen = createAccounts({ host, resetKeys: () => setDialogKeys(undefined) })
  const askAgent = async (q: Parameters<typeof QuestionHeader>[0]["q"], id: string, text: string) => {
    type State = { status: "waiting" } | { status: "done"; reply: string } | { status: "error"; message: string }
    const [state, setState] = createSignal<State>({ status: "waiting" })
    let closed = false
    let close = () => {}
    const closedWindow = new Promise<void>((resolve) => {
      close = () => {
        if (closed) return
        closed = true
        setDialogKeys(undefined)
        host.dialogs.clear()
        resolve()
      }
    })

    setDialogKeys({ enter: () => void (state().status !== "waiting" && close()) })
    host.dialogs.show(
      () => {
        const replyText = () => {
          const current = state()
          return current.status === "done" ? current.reply : current.status === "error" ? current.message : ""
        }
        const long = () => replyText().split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0) > 12
        return (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <QuestionHeader q={q} hint="esc" />
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>You asked:</text>
            </box>
            <text wrapMode="word" fg={theme.text.base}>
              {text}
            </text>
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.info}>{state().status === "error" ? "Failed:" : "The agent:"}</text>
            </box>
            <Show when={state().status !== "waiting"} fallback={<text fg={color("muted")}>Waiting for the agent…</text>}>
              <Show
                when={long()}
                fallback={
                  <Show when={state().status === "error"} fallback={<Markdown content={replyText()} />}>
                    <text wrapMode="word" fg={color("danger")}>
                      {replyText()}
                    </text>
                  </Show>
                }
              >
                <scrollbox height={12} flexShrink={0} scrollbarOptions={scrollbar()}>
                  <Markdown content={replyText()} />
                </scrollbox>
              </Show>
            </Show>
          </box>
        )
      },
      () => close(),
      { size: "large" },
    )

    void api
      .btw({ id, text })
      .then(() => api.list())
      .then((fresh) => {
        const reply = fresh.questions.find((x) => x.id === id)?.thread.filter((m) => m.role === "assistant").at(-1)?.text
        setState({ status: "done", reply: reply ?? "The agent sent no reply." })
        if (closed) host.toast("The agent replied to your side question.", "success")
        load()
      })
      .catch((error) => {
        setState({ status: "error", message: message(error) })
        if (closed) host.toast(`Asking the agent failed: ${message(error)}`, "error")
      })

    await closedWindow
  }

  const answerQuestion = async (id: string) => {
    if (busy()) return
    setBusy(true)
    try {
      await runAnswer(id)
    } finally {
      setBusy(false)
    }
  }

  const runAnswer = async (id: string) => {
    const find = () => snapQuestions().find((x) => x.id === id)
    const send = async (run: () => Promise<unknown>, done: string) => {
      try {
        await run()
        host.toast(done, "success")
        load()
      } catch (error) {
        host.toast(`Failed: ${message(error)}`, "error")
      }
    }

    for (;;) {
      const q = find()
      if (!q || q.status !== "pending") {
        host.toast("That question is no longer waiting.", "warning")
        return
      }
      const choice = await new Promise<string | undefined>((resolve) => {
        const items: { label: string; value: string; hint?: string; extra?: boolean; recommended?: boolean }[] = [
          ...q.options.map((option, index) => ({
            label: option.label,
            value: `option:${index}`,
            hint: option.description,
            recommended: option.recommended,
          })),
          { label: "Write your own answer…", value: "custom", extra: true },
          { label: "Ask the agent about this…", value: "btw", extra: true, hint: q.thinking ? "The agent is answering your last side question…" : undefined },
        ]
        let done = false
        const finish = (value: string | undefined) => {
          if (done) return
          done = true
          setDialogKeys(undefined)
          host.dialogs.clear()
          resolve(value)
        }
        const [cursor, setCursor] = createSignal(Math.max(0, items.findIndex((item) => item.recommended)))
        const tint = (position: number) => (lit(cursor() === position) ? theme.selected.text : theme.text.base)
        const move = (delta: number) => (setKeyed(true), setCursor((i) => (i + delta + items.length) % items.length))
        let optionScroll: any

        setDialogKeys({ up: () => move(-1), down: () => move(1), enter: () => finish(items[cursor()].value) })
        host.dialogs.show(
          () => {
            createEffect(() => {
              const position = cursor()
              queueMicrotask(() => optionScroll?.scrollChildIntoView?.(`question-option-${position}`))
            })
            const rows = (text: string, width: number) =>
              text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / width)), 0)
            const wanted =
              rows(q.question, 70) +
              1 +
              rows(q.context.trim() || "The agent gave no context.", 76) +
              1 +
              items.reduce(
                (n, item, index) =>
                  n + rows(item.label, 70) + (item.hint ? 1 + rows(item.hint, 76) + (index < items.length - 1 ? 1 : 0) : 0),
                0,
              )
            const height = Math.max(6, Math.min(wanted, host.rows() - 6))
            return (
              <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
                <scrollbox ref={(el: any) => (optionScroll = el)} height={height} flexShrink={0} scrollbarOptions={scrollbar()}>
                  <QuestionHeader q={q} hint="esc" flat />
                  <box flexShrink={0} marginTop={1} />
                  <For each={items}>
                    {(item, index) => (
                      <box
                        id={`question-option-${index()}`}
                        flexDirection="column"
                        marginBottom={item.hint && index() < items.length - 1 ? 1 : 0}
                        backgroundColor={lit(cursor() === index()) ? theme.selected.background : undefined}
                        onMouseUp={() => finish(item.value)}
                        onMouseMove={() => setCursor(index())}
                      >
                        <box flexDirection="row">
                          <text flexShrink={0} fg={tint(index())}>
                            {item.extra ? " " : ` ${index() + 1}. `}
                          </text>
                          <text flexGrow={1} flexShrink={1} wrapMode="word" fg={tint(index())}>
                            {`${item.label}${item.recommended ? " (Recommended)" : ""}`}
                          </text>
                        </box>
                        <Show when={item.hint}>
                          <box flexDirection="row" marginTop={1}>
                            <text flexShrink={0}>{" "}</text>
                            <text flexGrow={1} flexShrink={1} wrapMode="word" fg={color("muted")}>
                              {item.hint}
                            </text>
                          </box>
                        </Show>
                      </box>
                    )}
                  </For>
                </scrollbox>
              </box>
            )
          },
          () => finish(undefined),
          { size: "large", centered: true },
        )
      })
      if (choice === undefined) return

      if (choice.startsWith("option:")) {
        const option = q.options[Number(choice.slice("option:".length))]
        if (option) await send(() => api.answer({ id, answer: option.label }), "Answer sent to the agent.")
        return
      }
      if (choice === "custom") {
        const text = await askText(q, "Your answer:", "Type an answer")
        if (text) {
          await send(() => api.answer({ id, answer: text }), "Answer sent to the agent.")
          return
        }
        continue
      }
      if (choice === "btw") {
        const text = await askText(q, "Ask the agent:", "Your side question")
        if (text) await askAgent(q, id, text)
        continue
      }
    }
  }

  const cycle = (delta: number) => {
    const order: Tab[] = TABS.map((t) => t.id)
    setTab((t) => order[(order.indexOf(t) + delta + order.length) % order.length])
  }
  const flip = () => cycle(1)
  const close = () => host.navigation.close()

  const pending = createMemo(() => snapQuestions().filter((q) => q.status === "pending"))
  const [selectedId, setSelectedId] = createSignal<string | undefined>()
  const selectedIndex = createMemo(() => {
    const index = pending().findIndex((q) => q.id === selectedId())
    return index === -1 ? 0 : index
  })
  const moveSelection = (delta: number) => {
    const list = pending()
    if (list.length === 0) return
    setKeyed(true)
    setSelectedId(list[(selectedIndex() + delta + list.length) % list.length].id)
  }
  const onQuestions = () => tab() === "questions" && !busy() && pending().length > 0
  const onRoadmap = () => tab() === "roadmap" && !busy() && roadmapRows().length > 0
  const onPrs = () => tab() === "prs" && !busy() && snapEntries().length > 0
  const roadmapIndex = () => {
    const index = roadmapRows().findIndex((row) => row.task.id === selectedTask())
    return index === -1 ? 0 : index
  }
  const moveRoadmap = (delta: number) => {
    const rows = roadmapRows()
    if (rows.length === 0) return
    const next = (roadmapIndex() + delta + rows.length) % rows.length
    setKeyed(true)
    setSelectedTask(rows[next].task.id)
    const scroll = mainScroll as any
    const top = scroll?.scrollTop ?? 0
    const height = scroll?.viewport?.height ?? 10
    const line = roadmapLine(next)
    if (line < top) scroll?.scrollTo?.(line)
    else if (line >= top + height - 1) scroll?.scrollTo?.(line - height + 2)
  }
  const startsArchive = (rows: { archived: boolean }[], i: number) => rows[i].archived && !rows[i - 1]?.archived
  const roadmapLine = (index: number) => {
    const rows = roadmapRows()
    let line = 0
    for (let i = 0; i <= index && i < rows.length; i++) {
      if (startsArchive(rows, i)) line += i === 0 ? 2 : 3
      else if (rows[i].depth === 0 && i > 0) line += 1
      if (i < index) line += 1
    }
    return line
  }
  const prList = () => groups().flatMap((group) => group.entries)
  const prIndex = () => {
    const index = prList().findIndex((entry) => entry.url === selectedPr())
    return index === -1 ? 0 : index
  }
  const movePr = (delta: number) => {
    const list = prList()
    if (list.length === 0) return
    const next = (prIndex() + delta + list.length) % list.length
    setKeyed(true)
    setSelectedPr(list[next].url)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`pr-row-${next}`))
  }
  let mainScroll: { scrollBy: (delta: number) => void } | undefined

  host.commands(() => [
    {
      id: "the-board.answer",
      title: "Board: answer the oldest waiting question",
      palette: true,
      run: () => {
        const next = pending().toSorted((a, b) => a.askedAt - b.askedAt)[0]
        if (next) void answerQuestion(next.id)
        else host.toast("No agent is waiting for you.")
      },
    },
    ...(host.projects ? [{ id: "the-board.project", title: "Board: switch project", bind: "ctrl+p", palette: true, run: () => void chooseProject() }] : []),
    ...(host.signOut ? [{ id: "the-board.signout", title: "Board: sign out", bind: "ctrl+o", palette: true, run: () => host.signOut!() }] : []),
    { id: "the-board.account", title: "Board: git account", bind: "ctrl+a", palette: true, run: () => void accountsScreen.switchAccount(account()) },
    { id: "the-board.tab.prs", title: "Board: PRs", bind: "1", run: () => void setTab("prs") },
    { id: "the-board.tab.questions", title: "Board: Questions", bind: "2", run: () => void setTab("questions") },
    { id: "the-board.tab.next", title: "Board: next tab", bind: "tab", run: flip },
    { id: "the-board.tab.right", title: "Board: next tab (right)", bind: "right", hidden: true, run: flip },
    { id: "the-board.tab.left", title: "Board: previous tab (left)", bind: "left", hidden: true, run: () => cycle(-1) },
    { id: "the-board.tab.roadmap", title: "Board: Roadmap", bind: "3", run: () => void setTab("roadmap") },
    { id: "the-board.tab.agents", title: "Board: Agents", bind: "4", run: () => void setTab("agents") },
    { id: "the-board.agents.up", title: "Board: previous agent", bind: "up", hidden: true, enabled: onAgents, run: () => void moveAgent(-1) },
    { id: "the-board.agents.down", title: "Board: next agent", bind: "down", hidden: true, enabled: onAgents, run: () => void moveAgent(1) },
    { id: "the-board.agents.open", title: "Board: go to the selected agent", bind: "return", hidden: true, enabled: onAgents, run: () => void (agents()[agentIndex()] && openAgent(agents()[agentIndex()])) },
    { id: "the-board.prs.up", title: "Board: previous PR", bind: "up", hidden: true, enabled: onPrs, run: () => void movePr(-1) },
    { id: "the-board.prs.down", title: "Board: next PR", bind: "down", hidden: true, enabled: onPrs, run: () => void movePr(1) },
    {
      id: "the-board.prs.open",
      title: "Board: open the selected PR",
      bind: "return",
      hidden: true,
      enabled: onPrs,
      run: () => {
        const entry = prList()[prIndex()]
        if (entry) void pick(entry)
      },
    },
    { id: "the-board.roadmap.up", title: "Board: previous task", bind: "up", hidden: true, enabled: onRoadmap, run: () => void moveRoadmap(-1) },
    { id: "the-board.roadmap.down", title: "Board: next task", bind: "down", hidden: true, enabled: onRoadmap, run: () => void moveRoadmap(1) },
    {
      id: "the-board.roadmap.open",
      title: "Board: open the selected task",
      bind: "return",
      hidden: true,
      enabled: onRoadmap,
      run: () => {
        const row = roadmapRows()[roadmapIndex()]
        if (row) void pickTask(row.task)
      },
    },
    { id: "the-board.question.up", title: "Board: previous question", bind: "up", hidden: true, enabled: onQuestions, run: () => void moveSelection(-1) },
    { id: "the-board.question.down", title: "Board: next question", bind: "down", hidden: true, enabled: onQuestions, run: () => void moveSelection(1) },
    {
      id: "the-board.question.open",
      title: "Board: open the selected question",
      bind: "return",
      hidden: true,
      enabled: onQuestions,
      run: () => {
        const target = pending()[selectedIndex()]
        if (target) void answerQuestion(target.id)
      },
    },
    { id: "the-board.close", title: "Board: close", bind: "escape", run: close },
  ])
  const groups = createMemo(() =>
    snapStates()
      .toSorted((a, b) => a.urgency - b.urgency)
      .map((state) => ({ state, entries: snapEntries().filter((e) => e.state === state.id) }))
      .filter((g) => g.entries.length > 0),
  )
  const roadmapRows = createMemo(() => buildRoadmap(snapTasks()))

  const agents = createMemo(() => snapAgents())
  const [selectedAgent, setSelectedAgent] = createSignal<string | undefined>()
  const agentIndex = () => {
    const index = agents().findIndex((a) => a.sessionID === selectedAgent())
    return index === -1 ? 0 : index
  }
  const moveAgent = (delta: number) => {
    const list = agents()
    if (list.length === 0) return
    const next = (agentIndex() + delta + list.length) % list.length
    setKeyed(true)
    setHoverItem(undefined)
    setSelectedAgent(list[next].sessionID)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`agent-row-${next}`))
  }
  const openAgent = (agent: { sessionID: string; name: string }) => openSession(agent.sessionID, agent.name, "")
  // The row under the pointer inside an agent's PRs or Tasks box. Each row is hovered and clicked on its own, so the
  // agent's outline only lights up while the pointer is on the agent box itself.
  const [hoverItem, setHoverItem] = createSignal<string | undefined>()
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation()
  const openAgentPr = (url: string, sessionID: string) => {
    const entry = snapEntries().find((e) => e.url === url)
    if (entry) return void pick(entry)
    openSession(sessionID, "This PR")
  }
  const openAgentTask = (id: string, sessionID: string) => {
    const task = snapTasks().find((t) => t.id === id)
    if (task) return void pickTask(task)
    openSession(sessionID, "This task")
  }
  const onAgents = () => tab() === "agents" && !busy() && agents().length > 0

  const Agents = () => (
    <box flexDirection="column" gap={1}>
      <Show when={agents().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is active.</text>
        </box>
      </Show>
      <For each={agents()}>
        {(agent, index) => {
          const selected = () => lit(agentIndex() === index())
          const seen = () => lastSeen(agent, now())
          return (
            <box
              id={`agent-row-${index()}`}
              border
              borderStyle="rounded"
              borderColor={selected() ? color("warning") : isActive(agent) ? color("success") : theme.border}
              title={` ${clip(agent.name, 14)} · ${seen()} `}
              flexDirection="column"
              paddingLeft={1}
              paddingRight={1}
              onMouseMove={() => {
                setHoverItem(undefined)
                setSelectedAgent(agent.sessionID)
              }}
              onMouseUp={() => openAgent(agent)}
            >
              <Show when={agent.tasks.length === 0 && agent.prs.length === 0}>
                <text fg={color("muted")}>Nothing open.</text>
              </Show>
              <Show when={agent.prs.length > 0}>
                <box border borderStyle="rounded" borderColor={theme.border} bottomTitle={` PRs (${agent.prs.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.prs}>
                    {(item) => {
                      const label = () => snapStates().find((s) => s.id === item.state)
                      const key = `pr:${item.url}`
                      const hot = () => hoverItem() === key && !host.touch()
                      return (
                        <box
                          flexDirection={narrow() ? "column" : "row"}
                          backgroundColor={hot() ? theme.selected.background : undefined}
                          onMouseMove={(event: { stopPropagation(): void }) => {
                            stop(event)
                            setSelectedAgent(agent.sessionID)
                            setHoverItem(key)
                          }}
                          onMouseOut={() => hoverItem() === key && setHoverItem(undefined)}
                          onMouseUp={(event: { stopPropagation(): void }) => {
                            stop(event)
                            openAgentPr(item.url, agent.sessionID)
                          }}
                        >
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.selected.text : theme.text.base}>
                            {item.pr ? `#${item.pr} ` : ""}
                            {clip(item.title, narrow() ? Math.max(8, host.columns() - 10 - (item.pr ? String(item.pr).length + 2 : 0)) : 70)}
                          </text>
                          <text flexShrink={0} fg={ramp(label()?.urgency ?? 1)}>
                            {`${narrow() ? "" : " "}(${label()?.label ?? item.state})`}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </box>
              </Show>
              <Show when={agent.tasks.length > 0}>
                <box border borderStyle="rounded" borderColor={theme.border} bottomTitle={` Tasks (${agent.tasks.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.tasks}>
                    {(item) => {
                      const status = () => TASK_STATUSES.find((s) => s.id === item.status)
                      const key = `task:${item.id}`
                      const hot = () => hoverItem() === key && !host.touch()
                      return (
                        <box
                          flexDirection={narrow() ? "column" : "row"}
                          backgroundColor={hot() ? theme.selected.background : undefined}
                          onMouseMove={(event: { stopPropagation(): void }) => {
                            stop(event)
                            setSelectedAgent(agent.sessionID)
                            setHoverItem(key)
                          }}
                          onMouseOut={() => hoverItem() === key && setHoverItem(undefined)}
                          onMouseUp={(event: { stopPropagation(): void }) => {
                            stop(event)
                            openAgentTask(item.id, agent.sessionID)
                          }}
                        >
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.selected.text : theme.text.base}>
                            {clip(item.title, narrow() ? Math.max(8, host.columns() - 10) : 70)}
                          </text>
                          <text flexShrink={0} fg={ramp(status()?.urgency ?? 1)}>
                            {`${narrow() ? "" : " "}(${status()?.label ?? item.status})`}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </box>
              </Show>
            </box>
          )
        }}
      </For>
    </box>
  )
  const prsByTask = createMemo(() => {
    const byTask = new Map<string, string[]>()
    for (const entry of snapEntries()) byTask.set(entry.task, [...(byTask.get(entry.task) ?? []), entry.pr ? `#${entry.pr}` : "PR"])
    return byTask
  })
  const [roadmapWidth, setRoadmapWidth] = createSignal(0)
  const [prsWidth, setPrsWidth] = createSignal(0)
  // The numbers on the tabs. The server counts them when it sends only part of the board; otherwise they are counted here.
  const counts = createMemo(() => snapshot().counts ?? countsOf({ entries: snapEntries(), questions: snapQuestions(), tasks: snapTasks(), agents: snapAgents() }))
  const badge = (id: Tab) => (id === "prs" ? counts().prs : id === "questions" ? counts().questions : id === "agents" ? counts().agents : counts().roadmap)

  // The account this project signs in to its git host with: shown on the project bar, and switched with ctrl+a or by tapping it.
  const account = () => snapshot().account ?? NO_ACCOUNT

  // The same tabs at every width, with the same padding: [  1 PRs (3)  ]. On a narrow screen they flow onto a second row as
  // whole tabs, so none is ever torn apart; the key hint, which would wrap, is left out.
  /**
   * The project bar: the project the board shows and the git account it signs in with, at the right. Tapping the path (or ctrl+p) opens the
   * project switcher, tapping the account (or ctrl+a) the account switcher. Only for a host that can switch project.
   */
  const ProjectBar = () => {
    // A folder with no git remote has no account of its own; the entry stays, and opens the full list of accounts.
    const accountLabel = () => projectAccountLabel({ directory: host.directory() ?? "", host: account().host, kind: account().kind, login: account().login, state: account().state }) ?? "no git remote"
    // The account sits next to the project, on the left; the two actions (switch project, switch account) and sign-out are at the right.
    // On a narrow screen the hints are left out.
    const projectHint = () => (narrow() ? "" : "ctrl+p projects")
    const accountHint = () => (narrow() ? "" : "ctrl+a account")
    // The path keeps its end when it is longer than what the account, the hints and sign-out leave.
    // On a narrow screen the account and sign-out take a second line, so the path keeps the whole first one.
    const room = () =>
      narrow()
        ? Math.max(8, host.columns() - 4 - "Project: ".length)
        : Math.max(
            8,
            host.columns() - 4 - "Project: ".length - 2 - 2 - projectHint().length - (accountLabel() ? "Account: ".length + accountLabel()!.length + 2 + accountHint().length : 0) - (host.signOut ? 16 : 0),
          )
    const switchAccount = (event: { stopPropagation(): void }) => {
      event.stopPropagation()
      void accountsScreen.switchAccount(account())
    }
    const Account = () => (
      <Show when={accountLabel()}>
        <box flexDirection="row" flexShrink={0} onMouseUp={switchAccount}>
          <text fg={theme.text.muted} wrapMode="none">Account: </text>
          <text fg={account().state === "none" ? color("warning") : theme.text.base} wrapMode="none">{accountLabel()}</text>
        </box>
      </Show>
    )
    const SignOut = () => (
      <Show when={host.signOut}>
        <box onMouseUp={(event: { stopPropagation(): void }) => {
          event.stopPropagation()
          host.signOut!()
        }}>
          <text fg={theme.text.muted} flexShrink={0}>{narrow() ? "  sign out" : "  ctrl+o sign out"}</text>
        </box>
      </Show>
    )
    return (
      <box flexDirection={narrow() ? "column" : "row"} flexShrink={0} paddingLeft={1} paddingRight={1} border={["bottom"]} borderStyle="single" borderColor={theme.border} onMouseUp={() => void chooseProject()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={theme.text.muted} flexShrink={0}>Project: </text>
          <text fg={theme.action} wrapMode="none" flexShrink={1}>{fitStart(host.directory() ?? "default", room())}</text>
        </box>
        <Show
          when={!narrow()}
          fallback={
            <box flexDirection="row" flexShrink={0}>
              <Account />
              <SignOut />
            </box>
          }
        >
          <box flexDirection="row" flexShrink={0} marginLeft={2}>
            <Account />
          </box>
          <box flexGrow={1} />
          <text fg={color("muted")} wrapMode="none" flexShrink={0}>{projectHint()}</text>
          <Show when={accountHint()}>
            <box flexShrink={0} onMouseUp={switchAccount}>
              <text fg={color("muted")} wrapMode="none">{"  " + accountHint()}</text>
            </box>
          </Show>
          <SignOut />
        </Show>
      </box>
    )
  }

  /**
   * The project switcher: every project with its account at the right, a search box, and the accounts screen on the footer. Picking one makes
   * the host show it.
   */
  const chooseProject = async () => {
    const projects = host.projects
    if (!projects) return
    let choices: ProjectChoice[]
    try {
      choices = await projects.list()
    } catch (error) {
      return host.toast(`Could not list projects: ${message(error)}`, "error")
    }
    if (choices.length === 0) return host.toast("The server lists no projects.", "warning")
    const current = host.directory()
    // The account each project signs in to its host with. A server that cannot say leaves the rows as they were.
    const asides = new Map<string, string | undefined>()
    try {
      const answer = await api.projectAccounts({ projects: choices.map((choice) => ({ id: choice.id ?? "", directory: choice.directory })) })
      for (const row of answer.rows) asides.set(row.directory, projectAccountLabel(row))
    } catch {}
    const picked = await host.dialogs.select<string>({
      title: "Switch project",
      size: "large",
      placeholder: "Search",
      options: choices.map((choice) => ({
        title: choice.name,
        description: choice.directory,
        descriptionIsLabel: true,
        value: choice.directory,
        current: choice.directory === current,
        aside: asides.get(choice.directory),
      })),
      footer: [{ title: "Accounts", bind: "ctrl+a", value: ACCOUNTS }],
    })
    if (picked === ACCOUNTS) return void accountsScreen.switchAccount(account())
    if (!picked || picked === current) return
    projects.select(picked)
  }


  const Tabs = () => {
    return (
      <box flexDirection="row" flexWrap={narrow() ? "wrap" : "no-wrap"} gap={narrow() ? 0 : 1} paddingLeft={1} border={["bottom"]} borderStyle="single" borderColor={theme.border} flexShrink={0}>
        <For each={TABS}>
          {(item) => {
            const active = () => tab() === item.id
            const alert = () => item.id === "questions" && pending().length > 0
            const pad = "  "
            return (
              <box flexDirection="row" flexShrink={0} marginRight={narrow() ? 1 : 0} onMouseUp={() => setTab(item.id)}>
                <text fg={active() ? theme.action : color("muted")} wrapMode="none">
                  {`[${pad}${item.key} ${item.label}`}
                </text>
                <Show when={badge(item.id) > 0}>
                  <text fg={alert() ? color("warning") : color("muted")} wrapMode="none">{` (${badge(item.id)})`}</text>
                </Show>
                <text fg={active() ? theme.action : color("muted")} wrapMode="none">{`${pad}]`}</text>
              </box>
            )
          }}
        </For>
        <Show when={!narrow()}>
          <box flexGrow={1} />
          <box flexDirection="row" gap={2} paddingRight={1}>
            <text fg={color("muted")}>tab switch · esc close</text>
          </box>
        </Show>

      </box>
    )
  }

  const Prs = () => (
    <box flexDirection="column" gap={1}>
      <Show when={groups().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No active PR.</text>
        </box>
      </Show>
      <For each={groups()}>
        {(group) => (
          <box
            border
            borderStyle="rounded"
            borderColor={ramp(group.state.urgency)}
            title={` ${group.state.label} (${group.entries.length}) `}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={group.entries}>
              {(entry, index) => {
                const prefix = () => (entry.pr ? `#${entry.pr} ` : "")
                // "amber · 3m ago": the agent that owns the PR, then how long ago it last changed.
                const agoText = () => `${entry.agent ? `${entry.agent} · ` : ""}${age(entry.updatedAt)} ago`
                const titleMax = () => (prsWidth() > 0 ? Math.max(8, prsWidth() - prefix().length - agoText().length - 2) : 60)
                const selected = () => lit(prList()[prIndex()]?.url === entry.url)
                const fg = () => (selected() ? theme.selected.text : theme.text.base)
                return (
                  <box
                    id={`pr-row-${prList().findIndex((item) => item.url === entry.url)}`}
                    flexDirection="column"
                    onMouseMove={() => setSelectedPr(entry.url)}
                    onMouseUp={() => void pick(entry)}
                  >
                    <Show when={index() > 0}>
                      <box border={["top"]} borderStyle="single" borderColor={theme.border} />
                    </Show>
                    <box
                      ref={(el: any) => {
                        el.onSizeChange = () => el.width > 0 && setPrsWidth(el.width)
                        if (el.width > 0) setPrsWidth(el.width)
                      }}
                      flexDirection="row"
                      justifyContent="space-between"
                      gap={2}
                      backgroundColor={selected() ? theme.selected.background : undefined}
                    >
                      <text flexShrink={1} wrapMode="none" fg={fg()}>
                        {prefix()}
                        {clip(entry.title, titleMax())}
                      </text>
                      <text flexShrink={0} fg={selected() ? theme.selected.text : color("muted")}>
                        {agoText()}
                      </text>
                    </box>
                    <Show when={entry.note}>
                      <text wrapMode="word" fg={color("muted")}>
                        {entry.note}
                      </text>
                    </Show>
                  </box>
                )
              }}
            </For>
          </box>
        )}
      </For>
    </box>
  )

  const Roadmap = () => (
    <box flexDirection="column">
      <Show when={roadmapRows().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No active task.</text>
        </box>
      </Show>
      <For each={roadmapRows()}>
        {(row) => {
          const status = () => TASK_STATUSES.find((s) => s.id === row.task.status)
          const selected = () => lit(roadmapIndex() === roadmapRows().indexOf(row))
          const fg = () => (selected() ? theme.selected.text : row.archived ? treeGray : theme.text.base)
          const firstArchived = () => startsArchive(roadmapRows(), roadmapRows().indexOf(row))
          const statusText = () => (row.archived ? "" : ` (${status()?.label ?? row.task.status})`)
          const agentText = () => (row.task.agent && !row.archived ? `${row.task.agent}: ` : "")
          const prText = () => (row.archived ? "" : (prsByTask().get(row.task.id) ?? []).map((pr) => ` ${pr}`).join(""))
          const titleMax = () =>
            roadmapWidth() > 0 ? Math.max(8, roadmapWidth() - row.prefix.length - agentText().length - prText().length - statusText().length) : 60
          return (
            <box flexDirection="column">
              <Show when={firstArchived()}>
                <text flexShrink={0} wrapMode="none" fg={treeGray} marginTop={roadmapRows().indexOf(row) > 0 ? 1 : 0} marginBottom={1}>
                  {`─── Archived ${"─".repeat(Math.max(0, roadmapWidth() - 13))}`}
                </text>
              </Show>
              <box
                ref={(el: any) => {
                  el.onSizeChange = () => el.width > 0 && setRoadmapWidth(el.width)
                  if (el.width > 0) setRoadmapWidth(el.width)
                }}
                flexDirection="row"
                marginTop={row.depth === 0 && roadmapRows().indexOf(row) > 0 && !firstArchived() ? 1 : 0}
                backgroundColor={selected() ? theme.selected.background : undefined}
                onMouseMove={() => setSelectedTask(row.task.id)}
                onMouseUp={() => void pickTask(row.task)}
              >
                <Show when={row.prefix}>
                  <text flexShrink={0} fg={treeGray}>
                    {row.prefix}
                  </text>
                </Show>
                <Show when={agentText()}>
                  <text flexShrink={0} fg={treeGray}>
                    {agentText()}
                  </text>
                </Show>
                <text flexShrink={1} wrapMode="none" fg={fg()}>
                  {clip(row.task.title, titleMax())}
                </text>
                <Show when={prText()}>
                  <text flexShrink={0} fg={treeGray}>
                    {prText()}
                  </text>
                </Show>
                <text flexShrink={0} fg={row.archived ? treeGray : ramp(status()?.urgency ?? 1)}>
                  {statusText()}
                </text>
              </box>
            </box>
          )
        }}
      </For>
    </box>
  )

  const Questions = () => (
    <box flexDirection="column" gap={1}>
      <Show when={pending().length === 0}>
        <box border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is waiting for you.</text>
        </box>
      </Show>
      <For each={pending()}>
        {(q, index) => (
          <box
            border
            borderStyle="rounded"
            borderColor={lit(index() === selectedIndex()) ? color("warning") : color("muted")}
            title={narrow() ? ` ${age(q.askedAt)} ago ` : ` ${clip(q.question, 70)} · ${age(q.askedAt)} ago `}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
            onMouseMove={() => setSelectedId(q.id)}
            onMouseUp={() => void answerQuestion(q.id)}
          >
            <Show when={narrow()}>
              <text wrapMode="word" fg={theme.text.base} marginBottom={1}>{q.question}</text>
            </Show>
            <text wrapMode="word" fg={color("muted")}>{q.context.trim() || "No description."}</text>
          </box>
        )}
      </For>
    </box>
  )

  const Queue = () => {
    const q = () => snapQueue()
    const [hovered, setHovered] = createSignal<string>()
    const hover = (id: string) => (hovered() === id && !host.touch() ? theme.selected.background : undefined)
    const open = (id: string, description: string, sessionID: string | undefined) =>
      openSession(sessionID ?? null, `"${description}" (${id})`, "It was queued before sessions were recorded.")
    const running = () => q().jobs.filter((job) => job.state === "running").length
    // On a phone the row has no room to spare: the weight tag goes, and the description gets what is left after the mark, the
    // agent and the time, and ends in "…". Outside: page padding 2, border 2, box padding 2, gap 2, and the time's own padding 1.
    const tag = (weight: string) => (narrow() ? "" : `[${weight}] `)
    const room = (prefix: string, right: string) => (narrow() ? Math.max(4, host.columns() - 9 - prefix.length - right.length) : 60)
    // A command that runs has a filled arrow, one that waits for its turn an empty circle.
    const mark = (state: string) => (state === "running" ? "▶" : "○")
    const who = (agent: string | null | undefined) => (agent ? `${agent} · ` : "")
    return (
      <box
        border
        borderStyle="rounded"
        borderColor={q().jobs.length ? color("success") : theme.border}
        title={` Queue · ${running()} running · ${q().jobs.length - running()} waiting `}
        bottomTitle={` CPU ${q().cpuPercent}% · RAM ${q().memPercent}% `}
        bottomTitleAlignment="right"
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
        flexShrink={0}
      >
        <scrollbox
          ref={(el: any) => queueMicrotask(() => el?.scrollTo?.(Infinity))}
          height={5}
          scrollbarOptions={scrollbar()}
          stickyScroll
          stickyStart="bottom"
          contentOptions={{ minHeight: "100%" }}
        >
          <box flexGrow={1} flexShrink={1} />
          <Show when={q().jobs.length === 0 && q().recent.length === 0}>
            <text fg={color("muted")}>Idle.</text>
          </Show>
          <For each={q().recent.toReversed()}>
            {(r) => {
              const failed = r.timedOut || r.cancelled || r.exitCode !== 0
              return (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  gap={2}
                  backgroundColor={hover(r.id)}
                  onMouseMove={() => setHovered(r.id)}
                  onMouseOut={() => setHovered(undefined)}
                  onMouseUp={() => open(r.id, r.description, r.sessionID)}
                >
                  <text flexGrow={1} flexShrink={1} wrapMode="none" fg={failed ? color("danger") : color("success")}>
                    {failed ? "✗" : "✓"} {tag(r.weight)}{clip(r.description, room(`✓ ${tag(r.weight)}`, `${who(r.agent)}${age(r.finishedAt)} ago`))}
                    {r.overBudget ? ` · over budget (${r.peakMb} MB, wrong tier)` : ""}
                  </text>
                  <text flexShrink={0} paddingRight={1} fg={color("muted")}>
                    {who(r.agent)}
                    {age(r.finishedAt)} ago
                  </text>
                </box>
              )
            }}
          </For>
          <For each={q().jobs.toSorted((a, b) => Number(a.state === "running") - Number(b.state === "running"))}>
            {(job) => (
              <box
                flexDirection="row"
                justifyContent="space-between"
                gap={2}
                backgroundColor={hover(job.id)}
                onMouseMove={() => setHovered(job.id)}
                onMouseOut={() => setHovered(undefined)}
                onMouseUp={() => open(job.id, job.description, job.sessionID)}
              >
                <text flexGrow={1} flexShrink={1} wrapMode="none" fg={color("muted")}>
                  {mark(job.state)} {tag(job.weight)}{clip(job.description, room(`${mark(job.state)} ${tag(job.weight)}`, `${who(job.agent)}${age(job.startedAt ?? job.queuedAt)}`))}
                  {job.paused ? " (paused)" : job.restored ? " (resumed)" : ""}
                </text>
                <text flexShrink={0} paddingRight={1} fg={color("muted")}>
                  {who(job.agent)}
                  {age(job.startedAt ?? job.queuedAt)}
                </text>
              </box>
            )}
          </For>
        </scrollbox>
      </box>
    )
  }

  return (
    <box flexDirection="column" height="100%" padding={1}>
      <Show when={host.projects}>
        <ProjectBar />
      </Show>
      <Tabs />
      <scrollbox ref={(el: any) => (mainScroll = el)} flexGrow={1} flexShrink={1} scrollbarOptions={scrollbar()}>
        <Show
          when={tab() === "roadmap"}
          fallback={
            <Show when={tab() === "prs"} fallback={<Show when={tab() === "agents"} fallback={<Questions />}><Agents /></Show>}>
              <Prs />
            </Show>
          }
        >
          <Roadmap />
        </Show>
      </scrollbox>
      <Queue />
    </box>
  )
}
