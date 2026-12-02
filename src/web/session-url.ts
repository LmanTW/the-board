/**
 * The address of a session in OpenCode's own web app, which the board's route shares an origin with.
 *
 * The app routes a session as /server/<server key>/session/<id>, where the key is the server's origin in base64url
 * (UTF-8, `+` and `/` swapped for `-` and `_`, no padding). Only the id matters: the app finds the project from it.
 */
export function sessionUrl(origin: string, sessionID: string) {
  const bytes = new TextEncoder().encode(origin.replace(/\/+$/, ""))
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  const key = btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return `${origin.replace(/\/+$/, "")}/server/${key}/session/${encodeURIComponent(sessionID)}`
}
