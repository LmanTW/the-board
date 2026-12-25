import { findAgent, formatMessage, MAX_MESSAGE_CHARS, MessageLimiter } from "../agent-messages.js"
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
