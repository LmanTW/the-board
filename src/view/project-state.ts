import { createSignal } from "solid-js"

/**
 * The project the TUI board shows. It is the board's own choice, kept for as long as the TUI runs and shared by every place the board is shown
 * (the home page and the side panel of any session), so switching project in one is seen in the others. Until a project is chosen the board
 * follows the folder it was opened from (a session's, or the one OpenCode was started in).
 */
const [chosen, setChosen] = createSignal<string | undefined>()

/** The project the person picked, or undefined while the board follows where it was opened. */
export const chosenProject = chosen

export function chooseProject(directory: string | undefined) {
  setChosen(directory)
}

/** The directory to show: the one chosen, else where the board was opened from. */
export const projectDirectory = (openedFrom: string | undefined) => chosen() ?? openedFrom
