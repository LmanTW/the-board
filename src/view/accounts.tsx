/** @jsxImportSource @opentui/solid */
import { createSignal, For } from "solid-js"
import type { PublicAccount } from "../forge/accounts.js"
import type { BoardHost, SelectOption } from "./host.js"

type Kind = "github" | "gitlab"

const NAMES: Record<Kind, string> = { github: "GitHub", gitlab: "GitLab" }
const MAIN_HOST: Record<Kind, string> = { github: "github.com", gitlab: "gitlab.com" }

/** Where a person makes a token on a host, and what it needs. Shown while the token is asked for. */
export function tokenHelp(kind: Kind, host: string): { url: string; lines: string[] } {
  if (kind === "gitlab")
    return {
      url: `https://${host}/-/user_settings/personal_access_tokens?name=the-board&scopes=api`,
      lines: ["Make a personal access token with the \"api\" scope: the board reads merge requests and writes comments, so read_api is not enough."],
    }
  return {
    url: `https://${host}/settings/personal-access-tokens/new`,
    lines: [
      "Make a fine-grained token for the repositories the agents work in, with: Pull requests (read and write), Contents (read), Commit statuses (read), Checks (read) and Metadata (read).",
      "A classic token with the \"repo\" scope works too, and gives more than it needs.",
    ],
  }
}

/** The row for an account in the list. Short: it has to fit a phone. The ● in front of the row says which account this project uses. */
export function describeAccount(account: PublicAccount) {
  return [account.host, account.default ? "default" : "", account.pinned ? "pinned here" : "", account.source === "env" ? "env" : "", account.refused ? "token refused" : ""].filter(Boolean).join(" · ")
}

/** Which account each host uses in this project: the one pinned here, else the host's default. */
export function usedHere(accounts: PublicAccount[]): Set<string> {
  const used = new Set<string>()
  for (const host of new Set(accounts.map((a) => a.host))) {
    const onHost = accounts.filter((a) => a.host === host)
    const chosen = onHost.find((a) => a.pinned) ?? onHost.find((a) => a.default) ?? onHost[0]
    if (chosen) used.add(chosen.id)
  }
  return used
}

/**
 * The accounts screen: the list of accounts, adding one for a platform, and choosing which one this project uses on each host.
 * It is made of the host's own pop-ups, so it looks the same in the TUI panel and on the web page. A token is typed into a field
 * that draws dots, and goes to the server once; the board never receives one back.
 */
export function createAccounts(input: { host: BoardHost; resetKeys: () => void }) {
  const { host } = input
  const theme = host.theme
  const api = host.api
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

  const close = () => host.dialogs.clear()

  /** A line of text, or undefined when dismissed. */
  const askLine = (title: string, hint: string, placeholder: string) =>
    new Promise<string | undefined>((resolve) => {
      let done = false
      let typed = ""
      const finish = (value: string | undefined) => {
        if (done) return
        done = true
        close()
        resolve(value?.trim() ? value.trim() : undefined)
      }
      input.resetKeys()
      host.dialogs.show(
        () => (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={theme.text.base} wrapMode="none" flexShrink={1}>{title}</text>
              <text fg={theme.text.muted} flexShrink={0}>esc</text>
            </box>
            <text fg={theme.text.muted} wrapMode="word">
              {hint}
            </text>
            <box marginTop={1} border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexShrink={0}>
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

  /**
   * A token. OpenTUI's input has no password mode, so the real input is one cell wide with invisible text and no cursor, and what the
   * eye sees is a line of dots as long as the text. The token is never drawn: not in the cells, so not in a screenshot or a copied screen.
   */
  const askSecret = (title: string, lines: string[]) =>
    new Promise<string | undefined>((resolve) => {
      let done = false
      let typed = ""
      const [length, setLength] = createSignal(0)
      const finish = (value: string | undefined) => {
        if (done) return
        done = true
        typed = ""
        close()
        resolve(value?.trim() ? value.trim() : undefined)
      }
      input.resetKeys()
      host.dialogs.show(
        () => (
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={theme.text.base} wrapMode="none" flexShrink={1}>{title}</text>
              <text fg={theme.text.muted} flexShrink={0}>esc</text>
            </box>
            <For each={lines}>
              {(line) => (
                <text fg={theme.text.muted} wrapMode="word" marginTop={1}>
                  {line}
                </text>
              )}
            </For>
            <box marginTop={1} border borderStyle="rounded" borderColor={theme.border} paddingLeft={1} paddingRight={1} flexDirection="row" flexShrink={0}>
              <text fg={length() ? theme.text.base : theme.text.muted} wrapMode="none" flexGrow={1} flexShrink={1}>
                {length() ? `${"•".repeat(Math.min(length(), 48))}${length() > 48 ? `… (${length()})` : ""}` : "paste the token here"}
              </text>
              <input
                focused
                width={1}
                maxLength={400}
                showCursor={false}
                textColor="transparent"
                focusedTextColor="transparent"
                cursorColor="transparent"
                onInput={(value: string) => {
                  typed = value
                  setLength(value.length)
                }}
                onSubmit={(value: string) => finish(value ?? typed)}
              />
            </box>
            <text fg={theme.text.muted} marginTop={1}>
              enter to add · esc to cancel
            </text>
          </box>
        ),
        () => finish(undefined),
        { size: "large" },
      )
    })

  const toast = host.toast

  /** Checks the token with the host, saves the account, and says whose it is. */
  const addWith = async (kind: Kind, hostName: string, token: string) => {
    toast(`Checking the token with ${hostName}…`, "info")
    try {
      const added = await api.addAccount({ kind, host: hostName, token })
      toast(`Signed in to ${hostName} as ${added.login}.`, "success")
      return true
    } catch (error) {
      toast(message(error), "error")
      return false
    }
  }

  /** Adds an account, or replaces a token: the platform, the host, then an import or a token. Resolves when it is over. */
  const addFlow = async (fixed?: { kind: Kind; host: string }) => {
    let kind = fixed?.kind
    let hostName = fixed?.host
    if (!kind) {
      kind = await host.dialogs.select<Kind>({
        title: "Add an account: which platform?",
        options: [
          { title: "GitHub", value: "github", description: "github.com, GitHub Enterprise" },
          { title: "GitLab", value: "gitlab", description: "gitlab.com, self-hosted GitLab" },
        ],
      })
      if (!kind) return
    }
    if (!hostName) {
      const picked = await host.dialogs.select<string>({
        title: `${NAMES[kind]}: which host?`,
        options: [
          { title: MAIN_HOST[kind], value: MAIN_HOST[kind] },
          { title: "Another host…", value: "", description: kind === "gitlab" ? "self-hosted" : "Enterprise" },
        ],
      })
      if (picked === undefined) return
      hostName = picked
      if (!hostName) {
        const typed = await askLine(`${NAMES[kind]}: host name`, "The name of the server, without https://.", "code.corp.com")
        if (!typed) return
        hostName = typed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase()
      }
    }
    const importable = await api.importable({ kind, host: hostName }).then((r) => r.available, () => false)
    const tool = kind === "github" ? "gh" : "glab"
    const way = await host.dialogs.select<"import" | "paste" | "open">({
      title: `${NAMES[kind]}: how do you sign in?`,
      options: [
        ...(importable ? [{ title: `Import the ${tool} login`, value: "import" as const, description: "copies its token" }] : []),
        { title: "Paste a token", value: "paste" },
        { title: "Open the token page", value: "open", description: "then paste it" },
      ] as SelectOption<"import" | "paste" | "open">[],
    })
    if (!way) return
    if (way === "import") {
      toast(`Checking the ${tool} login with ${hostName}…`, "info")
      try {
        const added = await api.importAccount({ kind, host: hostName })
        toast(`Signed in to ${hostName} as ${added.login}.`, "success")
      } catch (error) {
        toast(message(error), "error")
      }
      return
    }
    const help = tokenHelp(kind, hostName)
    if (host.insecure?.()) {
      const go = await host.dialogs.select<"go" | "stop">({
        title: "This connection is not private",
        options: [
          { title: "Stop", value: "stop", description: "use https, or open the board on the machine itself" },
          { title: "Send the token anyway", value: "go", description: "readable by anyone on the network" },
        ],
      })
      if (go !== "go") return
    }
    if (way === "open") host.navigation.openUrl(help.url)
    const token = await askSecret(`${NAMES[kind]}: paste a token`, [`Host: ${hostName}`, ...help.lines, ...(way === "open" ? [] : [`Make one at ${help.url}`])])
    if (!token) return
    await addWith(kind, hostName, token)
  }

  const accountMenu = async (account: PublicAccount, here: boolean) => {
    const choice = await host.dialogs.select<"use" | "default" | "unpin" | "token" | "remove">({
      title: `${account.login} on ${account.host}`,
      options: [
        { title: "Use it in this project", value: "use", disabled: here && account.pinned },
        { title: "Use the host's default here", value: "unpin", disabled: !account.pinned },
        { title: "Make it the default", value: "default", disabled: account.default || account.source === "env", description: account.host },
        { title: "Replace the token", value: "token", disabled: account.source === "env" },
        { title: "Remove the account", value: "remove", disabled: account.source === "env", description: account.source === "env" ? "from an environment variable" : "forgets the token" },
      ],
    })
    if (!choice) return false
    try {
      if (choice === "use") await api.pinAccount({ id: account.id })
      else if (choice === "unpin") await api.pinAccount({ id: "", host: account.host })
      else if (choice === "default") await api.setDefaultAccount({ id: account.id })
      else if (choice === "remove") {
        await api.removeAccount({ id: account.id })
        toast(`Removed ${account.login} on ${account.host}.`, "success")
      } else await addFlow({ kind: account.kind, host: account.host })
    } catch (error) {
      toast(message(error), "error")
    }
    return true
  }

  /** The accounts screen. It comes back to the list after each step, until it is dismissed. */
  const open = async () => {
    for (;;) {
      let rows: PublicAccount[]
      try {
        rows = (await api.accounts()).accounts
      } catch (error) {
        toast(`Could not read the accounts: ${message(error)}`, "error")
        return
      }
      const used = usedHere(rows)
      const choice = await host.dialogs.select<string>({
        title: "Accounts",
        size: "large",
        options: [
          ...rows.map((account): SelectOption<string> => ({
            title: `${NAMES[account.kind]}: ${account.login || "(an environment token)"}`,
            value: account.id,
            description: describeAccount(account),
            current: used.has(account.id),
          })),
          { title: rows.length ? "Add another account…" : "Add an account…", value: "+add", description: rows.length ? undefined : "none yet: no PR access" },
        ],
      })
      if (!choice) return
      if (choice === "+add") await addFlow()
      else {
        const account = rows.find((a) => a.id === choice)
        if (account && !(await accountMenu(account, used.has(account.id)))) return
      }
    }
  }

  return { open }
}
