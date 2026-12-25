/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { getTreeSitterClient, RGBA, SyntaxStyle } from "@opentui/core"
import { spawn } from "node:child_process"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { TheBoard } from "./rpc.js"
import { emptySnapshot, shareStructure, type Snapshot } from "./board"
import { TASK_STATUSES } from "./tasks.js"
import type { Task } from "./tasks.js"
import { buildRoadmap } from "./roadmap.js"
import { isActive, lastSeen } from "./agents.js"
import { canArchive, deletionScope } from "./tasks.js"

type Tone = "success" | "warning" | "danger" | "neutral"
type Tab = "prs" | "questions" | "roadmap" | "agents"

const TABS: { id: Tab; label: string; key: string }[] = [
  { id: "prs", label: "PRs", key: "1" },
  { id: "questions", label: "Questions", key: "2" },
  { id: "roadmap", label: "Roadmap", key: "3" },
  { id: "agents", label: "Agents", key: "4" },
]

let keepOpen = false

const [now, setNow] = createSignal(Date.now())

const age = (at: number) => {
  const s = Math.max(0, Math.round((now() - at) / 1000))
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

function Board(props: { sessionID: string }) {
  const context = usePlugin()
  const raw = context.client.rpc(TheBoard)
  const where = () => {
    const session = context.data.session.get(props.sessionID) as { location?: { directory?: string } } | undefined
    const directory = session?.location?.directory
    return { location: directory ? { directory } : (context.location ?? context.data.location.default()) }
  }
  const rpc = {
    list: () => raw.list({}, where()),
    remove: (input: { url: string }) => raw.remove(input, where()),
    answer: (input: { id: string; answer: string }) => raw.answer(input, where()),
    dismiss: (input: { id: string }) => raw.dismiss(input, where()),
    archive: (input: { id: string }) => raw.archive(input, where()),
    deleteTask: (input: { id: string }) => raw.deleteTask(input, where()),
    btw: (input: { id: string; text: string }) => raw.btw(input, where()),
    events: raw.events,
  }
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
  let unsubscribe: (() => void) | undefined
  const subscribe = () => {
    unsubscribe?.()
    unsubscribe = rpc.events.on("updated", load)
  }
  const load = () => {
    const ticket = ++latest
    void (rpc.list() as Promise<Snapshot>)
      .then((next) => {
        if (ticket === latest) setSnapshot((previous) => shareStructure(previous, next))
      })
      .catch(() => {
        if (ticket === latest) subscribe()
      })
  }
  createEffect(
    on(
      () => where().location.directory,
      () => {
        setSnapshot(emptySnapshot)
        setSelectedTask(undefined)
        subscribe()
        load()
      },
    ),
  )
  onCleanup(() => unsubscribe?.())
  const clock = setInterval(load, 5000)
  const ticker = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => {
    clearInterval(clock)
    clearInterval(ticker)
  })

  const theme = context.theme
  const base = theme.text.base
  const border = theme.border.base
  const ramp = (urgency: number) => {
    const [from, to, at] =
      urgency < 0.5
        ? [theme.text.feedback.error.base, theme.text.feedback.warning.base, urgency / 0.5]
        : [theme.text.feedback.warning.base, theme.text.feedback.success.base, (urgency - 0.5) / 0.5]
    const mix = (a: number, b: number) => a + (b - a) * at
    return RGBA.fromValues(mix(from.r, to.r), mix(from.g, to.g), mix(from.b, to.b), 1)
  }
  const treeGray = RGBA.fromValues(0.5, 0.5, 0.5, 1)
  const color = (tone: Tone | "muted") => {
    if (tone === "muted" || tone === "neutral") return theme.text.muted
    if (tone === "success") return theme.text.feedback.success.base
    if (tone === "warning") return theme.text.feedback.warning.base
    return theme.text.feedback.error.base
  }

  const focusTranscript = () => {
    const release = () => {
      const focused = context.renderer.currentFocusedRenderable
      if (focused) focused.blur()
    }
    release()
    setTimeout(release, 50)
    setTimeout(release, 250)
  }

  const openSession = (sessionID: string | null, label: string, missing = "The agent must call pr_status once more.") => {
    if (!sessionID) {
      context.ui.toast.show({ message: `${label} has no session recorded. ${missing}`.trim(), variant: "warning" })
      return
    }
    const here = context.ui.router.current() as { type?: string; sessionID?: string } | undefined
    if (here?.type === "session" && here.sessionID === sessionID) {
      context.ui.toast.show({ message: `${label} belongs to this session.` })
      focusTranscript()
      return
    }
    try {
      if (context.ui.tabs.enabled() && context.ui.tabs.focus(sessionID)) return focusTranscript()
      context.ui.router.navigate({ type: "session", sessionID })
      focusTranscript()
    } catch (error) {
      context.ui.toast.show({
        message: `Could not open the session: ${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
    }
  }

  const openBrowser = (url: string) => {
    const fallback = (remote = false) => {
      const copied = context.renderer.copyToClipboardOSC52(url)
      const reason = remote ? "You are on an SSH connection" : "Could not open a browser"
      context.ui.toast.show({
        message: copied ? `${reason}. Copied the PR link instead: ${url}` : `${reason}: ${url}`,
        variant: "warning",
      })
    }
    if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) return fallback(true)
    const [cmd, args]: [string, string[]] =
      process.platform === "darwin"
        ? ["open", [url]]
        : process.platform === "win32"
          ? ["cmd", ["/c", "start", "", url]]
          : ["xdg-open", [url]]
    try {
      const child = spawn(cmd, args, { detached: true, stdio: "ignore" })
      child.on("error", fallback)
      child.on("exit", (code) => {
        if (code !== 0) fallback()
      })
      child.unref()
    } catch {
      fallback()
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
    const choice = await context.ui.dialog.select<"cancel" | "delete">({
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
      await rpc.deleteTask({ id: task.id })
      setSelectedTask(undefined)
      load()
      context.ui.toast.show({ message: `Deleted "${task.title}".`, variant: "success" })
    } catch (error) {
      context.ui.toast.show({ message: `Could not delete: ${error instanceof Error ? error.message : String(error)}`, variant: "error" })
    }
  }

  const pickTask = async (task: Task) => {
    const prs = snapEntries().filter((e) => e.task === task.id)
    const archivable = canArchive(snapTasks(), task)
    const choice = await context.ui.dialog.select<string>({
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
      if (context.renderer.copyToClipboardOSC52(task.title)) context.ui.toast.show({ message: `Copied "${task.title}".`, variant: "success" })
      else context.ui.toast.show({ message: "Could not copy to the clipboard.", variant: "warning" })
    } else if (choice === "delete") await deleteTask(task)
    else if (choice === "archive") {
      try {
        await rpc.archive({ id: task.id })
        setSelectedTask(undefined)
        load()
        context.ui.toast.show({ message: `Archived "${task.title}".`, variant: "success" })
      } catch (error) {
        context.ui.toast.show({ message: `Could not archive: ${error instanceof Error ? error.message : String(error)}`, variant: "error" })
      }
    } else if (choice?.startsWith("pr:")) {
      const entry = prs.find((e) => `pr:${e.url}` === choice)
      if (entry) await pick(entry)
    }
  }

  const pick = async (entry: { url: string; pr: number | null; task: string; title: string; sessionID: string | null }) => {
    const owner = snapTasks().find((t) => t.id === entry.task)
    const choice = await context.ui.dialog.select<"browser" | "session" | "task">({
      title: `${entry.pr ? `#${entry.pr} ` : ""}${entry.title}`,
      options: [
        { title: "Open the PR in the browser", value: "browser" },
        { title: "Go to the session", value: "session", disabled: !entry.sessionID },
        { title: "Reveal the task", value: "task", disabled: !owner },
      ],
    })
    if (choice === "browser") openBrowser(entry.url)
    if (choice === "session") openSession(entry.sessionID, entry.pr ? `PR #${entry.pr}` : "This PR")
    if (choice === "task") revealTask(entry.task)
  }

  const QuestionHeader = (props: {
    q: { question: string; context: string }
    hint: string
    flat?: boolean
  }) => {
    const body = props.q.context.trim() || "The agent gave no context."
    const estimatedLines = body.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0)
    return (
      <box flexDirection="column" flexShrink={0}>
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <text flexGrow={1} flexShrink={1} wrapMode="word" paddingRight={2} fg={base}>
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
          <scrollbox height={12} marginTop={1} flexShrink={0}>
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
        context.ui.dialog.clear()
        resolve(value?.trim() ? value.trim() : undefined)
      }
      let typed = ""
      setDialogKeys(undefined)
      context.ui.dialog.set({ size: "large" })
      context.ui.dialog.show(
        () => (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <QuestionHeader q={q} hint="esc" />
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.text.feedback.info.base}>{heading}</text>
            </box>
            <box border borderStyle="rounded" borderColor={border} paddingLeft={1} paddingRight={1} flexShrink={0}>
              <input
                focused
                placeholder={placeholder}
                onInput={(value: string) => (typed = value)}
                onSubmit={(value: string) => finish(value ?? typed)}
              />
            </box>
          </box>
        ),
        () => finish(undefined),
      )
    })

  const Markdown = (props: { content: string; streaming?: boolean }) => {
    const t = theme as any
    const style = SyntaxStyle.fromStyles(
      {
        default: { fg: t.markdown.text },
        conceal: { fg: t.text.muted },
        "markup.heading": { fg: t.markdown.heading, bold: true },
        "markup.strong": { fg: t.markdown.strong, bold: true },
        "markup.italic": { fg: t.markdown.emphasis, italic: true },
        "markup.strikethrough": { fg: t.text.muted },
        "markup.raw": { fg: t.markdown.code },
        "markup.raw.block": { fg: t.markdown.codeBlock },
        "markup.link": { fg: t.markdown.link },
        "markup.link.label": { fg: t.markdown.linkText, underline: true },
        "markup.link.url": { fg: t.markdown.link },
        "markup.list": { fg: t.markdown.listItem },
        "markup.quote": { fg: t.markdown.blockQuote, italic: true },
        comment: { fg: t.syntax.comment, italic: true },
        keyword: { fg: t.syntax.keyword },
        function: { fg: t.syntax.function },
        variable: { fg: t.syntax.variable },
        string: { fg: t.syntax.string },
        number: { fg: t.syntax.number },
        type: { fg: t.syntax.type },
        operator: { fg: t.syntax.operator },
        punctuation: { fg: t.syntax.punctuation },
      },
      context.renderer.nativeScene,
    )
    onCleanup(() => void context.renderer.idle().then(() => style.destroy()))
    return (
      <markdown
        content={props.content}
        syntaxStyle={style}
        conceal
        streaming={props.streaming}
        treeSitterClient={getTreeSitterClient()}
      />
    )
  }

  const [busy, setBusy] = createSignal(false)
  type DialogKeys = { up?: () => void; down?: () => void; enter?: () => void }
  const [dialogKeys, setDialogKeys] = createSignal<DialogKeys | undefined>()
  context.keymap.layer(() => ({
    mode: "global",
    priority: 100,
    commands: [
      { id: "the-board.dialog.up", bind: "up", hidden: true, enabled: () => !!dialogKeys()?.up, run: () => void dialogKeys()?.up?.() },
      { id: "the-board.dialog.down", bind: "down", hidden: true, enabled: () => !!dialogKeys()?.down, run: () => void dialogKeys()?.down?.() },
      { id: "the-board.dialog.enter", bind: "return", hidden: true, enabled: () => !!dialogKeys()?.enter, run: () => void dialogKeys()?.enter?.() },
    ],
  }))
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
        context.ui.dialog.clear()
        resolve()
      }
    })

    setDialogKeys({ enter: () => void (state().status !== "waiting" && close()) })
    context.ui.dialog.set({ size: "large" })
    context.ui.dialog.show(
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
              <text fg={theme.text.feedback.info.base}>You asked:</text>
            </box>
            <text wrapMode="word" fg={base}>
              {text}
            </text>
            <box marginTop={1} flexShrink={0}>
              <text fg={theme.text.feedback.info.base}>{state().status === "error" ? "Failed:" : "The agent:"}</text>
            </box>
            <Show
              when={state().status !== "waiting"}
              fallback={<text fg={color("muted")}>Waiting for the agent…</text>}
            >
              <Show
                when={long()}
                fallback={
                  <Show
                    when={state().status === "error"}
                    fallback={<Markdown content={replyText()} />}
                  >
                    <text wrapMode="word" fg={color("danger")}>
                      {replyText()}
                    </text>
                  </Show>
                }
              >
                <scrollbox height={12} flexShrink={0}>
                  <Markdown content={replyText()} />
                </scrollbox>
              </Show>
            </Show>
          </box>
        )
      },
      () => close(),
    )

    void rpc
      .btw({ id, text })
      .then(() => rpc.list() as Promise<Snapshot>)
      .then((fresh) => {
        const reply = fresh.questions.find((x) => x.id === id)?.thread.filter((m) => m.role === "assistant").at(-1)?.text
        setState({ status: "done", reply: reply ?? "The agent sent no reply." })
        if (closed) context.ui.toast.show({ message: "The agent replied to your side question.", variant: "success" })
        load()
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        setState({ status: "error", message })
        if (closed) context.ui.toast.show({ message: `Asking the agent failed: ${message}`, variant: "error" })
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
    const notify = (message: string, variant?: "success" | "warning" | "error") =>
      context.ui.toast.show({ message, variant })
    const send = async (run: () => Promise<unknown>, done: string) => {
      try {
        await run()
        notify(done, "success")
        load()
      } catch (error) {
        notify(`Failed: ${error instanceof Error ? error.message : String(error)}`, "error")
      }
    }

    for (;;) {
      const q = find()
      if (!q || q.status !== "pending") {
        notify("That question is no longer waiting.", "warning")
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
          context.ui.dialog.clear()
          resolve(value)
        }
        const [cursor, setCursor] = createSignal(Math.max(0, items.findIndex((item) => item.recommended)))
        const tint = (position: number) => (cursor() === position ? theme.text.action.primary.selected : base)
        const move = (delta: number) => setCursor((i) => (i + delta + items.length) % items.length)
        let optionScroll: any

        setDialogKeys({ up: () => move(-1), down: () => move(1), enter: () => finish(items[cursor()].value) })
        context.ui.dialog.set({ size: "large", centered: true })
        context.ui.dialog.show(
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
            const height = Math.max(6, Math.min(wanted, context.renderer.terminalHeight - 6))
            return (
              <box
                flexDirection="column"
                paddingLeft={2}
                paddingRight={2}
                paddingBottom={1}
              >
                <scrollbox ref={(el: any) => (optionScroll = el)} height={height} flexShrink={0}>
                  <QuestionHeader q={q} hint="esc" flat />
                  <box flexShrink={0} marginTop={1} />
                  <For each={items}>
                    {(item, index) => (
                      <box
                        id={`question-option-${index()}`}
                        flexDirection="column"
                        marginBottom={item.hint && index() < items.length - 1 ? 1 : 0}
                        backgroundColor={cursor() === index() ? theme.background.action.primary.selected : undefined}
                        onMouseUp={() => finish(item.value)}
                        onMouseOver={() => setCursor(index())}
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
        )
      })
      if (choice === undefined) return

      if (choice.startsWith("option:")) {
        const option = q.options[Number(choice.slice("option:".length))]
        if (option) await send(() => rpc.answer({ id, answer: option.label }), "Answer sent to the agent.")
        return
      }
      if (choice === "custom") {
        const text = await askText(q, "Your answer:", "Type an answer")
        if (text) {
          await send(() => rpc.answer({ id, answer: text }), "Answer sent to the agent.")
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
  const close = () => {
    keepOpen = false
    context.ui.panel.close()
  }

  const pending = createMemo(() => snapQuestions().filter((q) => q.status === "pending"))
  const [selectedId, setSelectedId] = createSignal<string | undefined>()
  const selectedIndex = createMemo(() => {
    const index = pending().findIndex((q) => q.id === selectedId())
    return index === -1 ? 0 : index
  })
  const moveSelection = (delta: number) => {
    const list = pending()
    if (list.length === 0) return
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
    setSelectedPr(list[next].url)
    queueMicrotask(() => (mainScroll as any)?.scrollChildIntoView?.(`pr-row-${next}`))
  }
  let mainScroll: { scrollBy: (delta: number) => void } | undefined

  context.keymap.layer(() => ({
    commands: [
      {
        id: "the-board.answer",
        title: "Board: answer the oldest waiting question",
        palette: true,
        run: () => {
          const next = pending().toSorted((a, b) => a.askedAt - b.askedAt)[0]
          if (next) void answerQuestion(next.id)
          else context.ui.toast.show({ message: "No agent is waiting for you." })
        },
      },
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
      { id: "the-board.close.q", title: "Board: close (q)", bind: "q", hidden: true, run: close },
    ],
  }))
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
        <box border borderStyle="rounded" borderColor={border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is active.</text>
        </box>
      </Show>
      <For each={agents()}>
        {(agent, index) => {
          const selected = () => agentIndex() === index()
          const seen = () => lastSeen(agent, now())
          return (
            <box
              id={`agent-row-${index()}`}
              border
              borderStyle="rounded"
              borderColor={selected() ? color("warning") : isActive(agent) ? color("success") : border}
              title={` ${agent.name} · ${seen()} `}
              flexDirection="column"
              paddingLeft={1}
              paddingRight={1}
              onMouseOver={() => {
                setHoverItem(undefined)
                setSelectedAgent(agent.sessionID)
              }}
              onMouseUp={() => openAgent(agent)}
            >
              <Show when={agent.tasks.length === 0 && agent.prs.length === 0}>
                <text fg={color("muted")}>Nothing open.</text>
              </Show>
              <Show when={agent.prs.length > 0}>
                <box border borderStyle="rounded" borderColor={border} bottomTitle={` PRs (${agent.prs.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.prs}>
                    {(item) => {
                      const label = () => snapStates().find((s) => s.id === item.state)
                      const key = `pr:${item.url}`
                      const hot = () => hoverItem() === key
                      return (
                        <box
                          flexDirection="row"
                          backgroundColor={hot() ? theme.background.action.primary.selected : undefined}
                          onMouseOver={(event: { stopPropagation(): void }) => {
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
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.text.action.primary.selected : base}>
                            {item.pr ? `#${item.pr} ` : ""}
                            {clip(item.title, 70)}
                          </text>
                          <text flexShrink={0} fg={ramp(label()?.urgency ?? 1)}>
                            {` (${label()?.label ?? item.state})`}
                          </text>
                        </box>
                      )
                    }}
                  </For>
                </box>
              </Show>
              <Show when={agent.tasks.length > 0}>
                <box border borderStyle="rounded" borderColor={border} bottomTitle={` Tasks (${agent.tasks.length}) `} flexDirection="column" paddingLeft={1} paddingRight={1}>
                  <For each={agent.tasks}>
                    {(item) => {
                      const status = () => TASK_STATUSES.find((s) => s.id === item.status)
                      const key = `task:${item.id}`
                      const hot = () => hoverItem() === key
                      return (
                        <box
                          flexDirection="row"
                          backgroundColor={hot() ? theme.background.action.primary.selected : undefined}
                          onMouseOver={(event: { stopPropagation(): void }) => {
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
                          <text flexShrink={1} wrapMode="none" fg={hot() ? theme.text.action.primary.selected : base}>
                            {clip(item.title, 70)}
                          </text>
                          <text flexShrink={0} fg={ramp(status()?.urgency ?? 1)}>
                            {` (${status()?.label ?? item.status})`}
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
  const badge = (id: Tab) =>
    id === "prs"
      ? snapEntries().length
      : id === "questions"
        ? pending().length
        : id === "agents"
          ? snapAgents().filter(isActive).length
          : snapTasks().filter((t) => !t.archived).length

  const Tabs = () => (
    <box flexDirection="row" gap={1} border={["bottom"]} borderStyle="single" borderColor={border} flexShrink={0}>
      <For each={TABS}>
        {(item) => {
          const active = () => tab() === item.id
          const alert = () => item.id === "questions" && pending().length > 0
          return (
            <box flexDirection="row" onMouseUp={() => setTab(item.id)}>
              <text fg={active() ? theme.text.action.primary.base : color("muted")}>
                {"[  "}
                {item.key} {item.label}
              </text>
              <Show when={badge(item.id) > 0}>
                <text fg={alert() ? color("warning") : color("muted")}>
                  {` (${badge(item.id)})`}
                </text>
              </Show>
              <text fg={active() ? theme.text.action.primary.base : color("muted")}>{"  ]"}</text>
            </box>
          )
        }}
      </For>
      <box flexGrow={1} />
      <box flexDirection="row" paddingRight={1}>
        <text fg={color("muted")}>tab switch · esc close</text>
      </box>
    </box>
  )

  const Prs = () => (
    <box flexDirection="column" gap={1}>
      <Show when={groups().length === 0}>
        <box border borderStyle="rounded" borderColor={border} paddingLeft={1} paddingRight={1}>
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
                const agoText = () => `${age(entry.updatedAt)} ago`
                const titleMax = () => (prsWidth() > 0 ? Math.max(8, prsWidth() - prefix().length - agoText().length - 2) : 60)
                const selected = () => prList()[prIndex()]?.url === entry.url
                const fg = () => (selected() ? theme.text.action.primary.selected : base)
                return (
                <box
                  id={`pr-row-${prList().findIndex((item) => item.url === entry.url)}`}
                  flexDirection="column"
                  onMouseOver={() => setSelectedPr(entry.url)}
                  onMouseUp={() => void pick(entry)}
                >
                  <Show when={index() > 0}>
                    <box border={["top"]} borderStyle="single" borderColor={border} />
                  </Show>
                  <box
                    ref={(el: any) => {
                      el.onSizeChange = () => el.width > 0 && setPrsWidth(el.width)
                      if (el.width > 0) setPrsWidth(el.width)
                    }}
                    flexDirection="row"
                    justifyContent="space-between"
                    gap={2}
                    backgroundColor={selected() ? theme.background.action.primary.selected : undefined}
                  >
                    <text flexShrink={1} wrapMode="none" fg={fg()}>
                      {prefix()}
                      {clip(entry.title, titleMax())}
                    </text>
                    <text flexShrink={0} fg={selected() ? theme.text.action.primary.selected : color("muted")}>{agoText()}</text>
                  </box>
                  <Show when={entry.note}>
                    <text wrapMode="word" fg={color("muted")}>{entry.note}</text>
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
        <box border borderStyle="rounded" borderColor={border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No active task.</text>
        </box>
      </Show>
      <For each={roadmapRows()}>
        {(row) => {
          const status = () => TASK_STATUSES.find((s) => s.id === row.task.status)
          const selected = () => roadmapIndex() === roadmapRows().indexOf(row)
          const fg = () => (selected() ? theme.text.action.primary.selected : row.archived ? treeGray : base)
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
                backgroundColor={selected() ? theme.background.action.primary.selected : undefined}
                onMouseOver={() => setSelectedTask(row.task.id)}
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
        <box border borderStyle="rounded" borderColor={border} paddingLeft={1} paddingRight={1}>
          <text fg={color("muted")}>No agent is waiting for you.</text>
        </box>
      </Show>
      <For each={pending()}>
        {(q, index) => (
          <box
            border
            borderStyle="rounded"
            borderColor={index() === selectedIndex() ? color("warning") : color("muted")}
            title={` ${clip(q.question, 70)} · ${age(q.askedAt)} ago `}
            flexDirection="column"
            paddingLeft={1}
            paddingRight={1}
            onMouseOver={() => setSelectedId(q.id)}
            onMouseUp={() => void answerQuestion(q.id)}
          >
            <text fg={color("muted")}>{q.context.trim() || "No description."}</text>
          </box>
        )}
      </For>
    </box>
  )

  const Queue = () => {
    const q = () => snapQueue()
    const [hovered, setHovered] = createSignal<string>()
    const hover = (id: string) => (hovered() === id ? theme.background.action.primary.selected : undefined)
    const open = (id: string, description: string, sessionID: string | undefined) =>
      openSession(sessionID ?? null, `"${description}" (${id})`, "It was queued before sessions were recorded.")
    const running = () => q().jobs.filter((job) => job.state === "running").length
    return (
      <box
        border
        borderStyle="rounded"
        borderColor={q().jobs.length ? color("success") : border}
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
                  onMouseOver={() => setHovered(r.id)}
                  onMouseOut={() => setHovered(undefined)}
                  onMouseUp={() => open(r.id, r.description, r.sessionID)}
                >
                  <text flexGrow={1} flexShrink={1} wrapMode="none" fg={failed ? color("danger") : color("success")}>
                    {failed ? "✗" : "✓"} [{r.weight}] {clip(r.description, 60)}
                    {r.overBudget ? ` · over budget (${r.peakMb} MB, wrong tier)` : ""}
                  </text>
                  <text flexShrink={0} fg={color("muted")}>{age(r.finishedAt)} ago</text>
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
                onMouseOver={() => setHovered(job.id)}
                onMouseOut={() => setHovered(undefined)}
                onMouseUp={() => open(job.id, job.description, job.sessionID)}
              >
                <text flexGrow={1} flexShrink={1} wrapMode="none" fg={color("muted")}>
                  ▶ [{job.weight}] {clip(job.description, 60)}
                  {job.paused ? " (paused)" : job.restored ? " (resumed)" : ""}
                </text>
                <text flexShrink={0} fg={color("muted")}>{age(job.startedAt ?? job.queuedAt)}</text>
              </box>
            )}
          </For>
        </scrollbox>
      </box>
    )
  }

  return (
    <box flexDirection="column" height="100%" padding={1}>
      <Tabs />
      <scrollbox ref={(el: any) => (mainScroll = el)} flexGrow={1} flexShrink={1}>
        <Show when={tab() === "roadmap"} fallback={
          <Show when={tab() === "prs"} fallback={<Show when={tab() === "agents"} fallback={<Questions />}><Agents /></Show>}>
            <Prs />
          </Show>
        }>
          <Roadmap />
        </Show>
      </scrollbox>
      <Queue />
    </box>
  )
}

export default Plugin.define({
  id: "the-board.tui",
  setup(context) {
    const disposePanel = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === "the-board"}>
          <Board sessionID={panel.sessionID} />
        </Show>
      ),
    })
    const disposeFollow = context.ui.slot({
      append: "app",
      render: () => {
        let lastSession: string | undefined
        createEffect(() => {
          const route = context.ui.router.current() as { type?: string; sessionID?: string }
          const session = route.type === "session" ? route.sessionID : undefined
          const previous = lastSession
          lastSession = session
          if (!keepOpen || !session || session === previous) return
          setTimeout(() => {
            if (keepOpen && !context.ui.panel.current()) context.ui.panel.open("the-board")
          }, 0)
        })
        return null
      },
    })
    const dispose = () => {
      disposePanel?.()
      disposeFollow?.()
    }
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "the-board.open",
          title: "Open the board",
          group: "Board",
          slash: { name: "board" },
          palette: true,
          run: () => {
            keepOpen = context.ui.panel.open("the-board")
          },
        },
      ],
    }))
    return () => dispose()
  },
})
