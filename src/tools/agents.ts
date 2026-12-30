import { isAbsolute } from "node:path"
import { findAgent, formatDispatch, inheritModel, formatMessage, MAX_MESSAGE_CHARS, MessageLimiter } from "../agent-messages.js"
import { agentName, text, type Editor, type Services } from "./context.js"

export function registerAgentTools(editor: Editor, services: Services) {
  const { queue, projectID, names, sessionInfo } = services
  const limiter = new MessageLimiter()
  let counter = 0

  editor.add({
    name: "agent_send",
    options: { codemode: false },
    description: [
      "Send a message to another agent of this project, by its name (task_list shows the names, and your own). It returns at once:",
      "the message reaches the other agent as a new prompt, merged with whatever else wakes it, even after a server restart.",
      "The other agent answers the same way, so the answer arrives later as a new message: end your turn instead of waiting for it, and do not poll.",
      "Use it when you need something from another agent or have something it must know, for example a task of yours that depends on its work.",
      "Do not use it to report to the human (use board_ask) and do not send a message that needs no action.",
      "Write the message so the other agent can act on it with no other context: say what you need and what you already know.",
      "An agent that you message again and again is refused for a while: wait for its answer.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        to: { type: "string", description: "Name of the agent, as task_list shows it (for example Alma)." },
        message: { type: "string", description: `What to tell it, at most ${MAX_MESSAGE_CHARS} characters.` },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { to: string; message: string }
      const message = (args.message ?? "").trim()
      if (!message) throw new Error("The message is empty.")
      if (message.length > MAX_MESSAGE_CHARS) throw new Error(`The message is ${message.length} characters; the limit is ${MAX_MESSAGE_CHARS}. Shorten it, or put the details in a file and name it.`)
      const from = await agentName(services, context.sessionID)
      if (!from) throw new Error("A subagent has no name, so it cannot send messages. Return what it found to the agent that started it.")
      const all = await names.all()
      const target = findAgent(all, args.to)
      if (!target) {
        const others = Object.values(all).filter((name) => name !== from).toSorted()
        throw new Error(`No agent named "${args.to}". ${others.length ? `Agents: ${others.join(", ")}.` : "There is no other agent yet."}`)
      }
      if (target === context.sessionID) throw new Error("That is you. Send the message to another agent.")
      if (!(await sessionInfo(target).catch(() => undefined))) throw new Error(`${all[target]}'s session no longer exists.`)
      const wait = limiter.take(context.sessionID, target)
      if (wait > 0) throw new Error(`You have sent ${all[target]} several messages already. Wait for its answer; you can send again in ${wait}s.`)
      queue.deliver({ id: `agent:${context.sessionID}:${target}:${Date.now()}:${++counter}`, projectID, sessionID: target, text: formatMessage(from, message) })
      return text(`Sent to ${all[target]}. It arrives as a new prompt and ${all[target]} answers the same way: end your turn instead of waiting.`)
    },
  })
}

export function registerDispatchTool(editor: Editor, services: Services) {
  const { ctx, queue, projectID, names, sessionInfo } = services
  // A started agent can start more: this keeps a mistake from becoming a flood.
  const limiter = new MessageLimiter(3, 10 * 60 * 1000)
  let counter = 0

  editor.add({
    name: "agent_dispatch",
    options: { codemode: false },
    description: [
      "Start a new agent on this project with a task, and return its name at once. The new agent is a normal agent of its own: it gets a name,",
      "uses the same model as you,",
      "appears on the board, and works in its own session, in parallel with you. It starts from nothing, so write the task so it can be done with no other context.",
      "It tells you when it is done with agent_send, and the message arrives as a new prompt: end your turn instead of waiting for it.",
      "NEVER use this unless the human has explicitly asked you to start another agent, or your own task says to. Doing the work yourself, or with a subagent, is the default.",
      "Each new agent costs the human model quota and queue capacity. You may start a few agents in ten minutes, and no more.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: `What the new agent must do, written to stand alone. At most ${MAX_MESSAGE_CHARS} characters.` },
        directory: { type: "string", description: "Absolute directory the new agent works in. Defaults to your own session's directory." },
      },
      required: ["task"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { task: string; directory?: string }
      const task = (args.task ?? "").trim()
      if (!task) throw new Error("The task is empty.")
      if (task.length > MAX_MESSAGE_CHARS) throw new Error(`The task is ${task.length} characters; the limit is ${MAX_MESSAGE_CHARS}. Shorten it, or put the details in a file and name it.`)
      const from = await agentName(services, context.sessionID)
      if (!from) throw new Error("A subagent cannot start agents. Return what it found to the agent that started it.")
      const session = await sessionInfo(context.sessionID)
      const directory = args.directory?.trim() || session?.directory || ctx.location.directory
      if (!isAbsolute(directory)) throw new Error(`The directory must be absolute, got "${directory}".`)
      const wait = limiter.take(context.sessionID, "dispatch")
      if (wait > 0) throw new Error(`You have started several agents already. Wait for them to report; you can start another in ${wait}s.`)
      // The new agent works on the model the dispatcher works on, variant included.
      const model = inheritModel(session?.model)
      const created = (await ctx.session.create({ location: { directory }, ...(model ? { model } : {}) } as Parameters<typeof ctx.session.create>[0])) as { id?: string }
      const sessionID = created?.id
      if (!sessionID) throw new Error("OpenCode did not return the new session.")
      const name = await names.assign(sessionID, async () => true)
      await ctx.session.update({ sessionID, title: name }).catch(() => undefined)
      queue.deliver({ id: `dispatch:${context.sessionID}:${sessionID}:${++counter}`, projectID, sessionID, text: formatDispatch(from, name, task) })
      return text(`Started ${name} in ${directory}. It begins at once and tells you when it is done with agent_send, as a new prompt: end your turn instead of waiting.`)
    },
  })
}
