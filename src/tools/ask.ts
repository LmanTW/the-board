import type { Option } from "../questions.js"
import { text, type Editor, type Services } from "./context.js"

export function registerAskTool(editor: Editor, { questions, notify, sessionInfo }: Services) {
  editor.add({
    name: "board_ask",
    options: { codemode: false },
    description: [
      "Ask the human a question through the project's board inbox. It returns at once: the answer arrives later as a new message. Use this instead of",
      "asking in chat whenever you need a decision, approval or missing information, so the human sees every",
      "agent's questions in one place. The board shows `question` as the title of the card and `context` as its",
      "body: make `question` a short title (under 70 characters) and `context` a short description of one or two",
      "sentences saying what you need decided. Do not repeat the options in `context` and do not write long",
      "background there: the options are listed separately, and the human can ask you side questions before answering.",
      "Always give options, and mark exactly one of them `recommended: true`: the answer you would pick yourself.",
      "Also set the PR's state to waiting_human with pr_status.",
      "After you call it, finish what you can without the answer and end your turn: when the human answers (or dismisses the question),",
      "the answer is sent to you as a new message, even after a server restart. Do not ask again and do not poll for it.",
    ].join(" "),
    input: {
      type: "object",
      properties: {
        question: { type: "string", description: "Short title of the question, shown as the card's border title. Under 70 characters." },
        context: {
          type: "string",
          description: "Short description shown as the card's body: one or two sentences. Do not include the options or long background.",
        },
        options: {
          type: "array",
          description:
            "Suggested answers. Exactly one must have recommended: true. The human can also write their own.",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              description: { type: "string" },
              recommended: { type: "boolean", description: "Set on exactly one option: the one you recommend." },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        branch: { type: "string", description: "Branch of the PR this question is about, if any." },
      },
      required: ["question", "context", "options"],
      additionalProperties: false,
    },
    execute: async (input, context) => {
      const args = input as { question: string; context: string; options?: Option[]; branch?: string }
      const recommended = (args.options ?? []).filter((o) => o.recommended).length
      if (recommended !== 1)
        throw new Error(
          `board_ask needs exactly one option with recommended: true, got ${recommended}. Call it again and mark the answer you would pick.`,
        )
      const session = await sessionInfo(context.sessionID)
      const question = await questions.ask({
        sessionID: context.sessionID,
        agent: session?.title ?? null,
        branch: args.branch ?? null,
        question: args.question,
        context: args.context,
        options: args.options ?? [],
      })
      notify()
      return text(
        `Asked the human: "${question.question}". Do not wait here: continue with anything that does not depend on the answer, then end your turn. The answer arrives as a new message when the human replies.`,
      )
    },
  })
}
