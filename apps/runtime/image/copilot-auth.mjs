// Where GitHub Copilot CLI keeps its login and what makes it one. Nothing runs on import, so
// the Desktop and the CLI host can import it; copilot-login.mjs starts a login when it is run.
//
// Copilot keeps its state in `$COPILOT_HOME` (`~/.copilot`): the signed-in accounts in
// `config.json`, user settings in `settings.json`. It keeps the token itself in the system
// keychain unless `storeTokenPlaintext` is set, and then beside the accounts in `config.json`.
// A keychain is shared by every home of the OS user, so Nuphos's homes use the file store,
// as they do for Cursor.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Copilot's directory in `home`. */
export const copilotDir = (home) => join(home, '.copilot')

/** The file that lists the accounts signed in to Copilot in `home`. */
export const copilotConfigFile = (home) => join(copilotDir(home), 'config.json')

/** Copilot's JSON files may start with `//` comment lines. */
function parse(text) {
  try {
    return JSON.parse(text.replace(/^(?:\s*\/\/[^\n]*\n)+/u, ''))
  } catch {
    return undefined
  }
}

/**
 * Whether `config.json`'s text names a signed-in account: Copilot lists them in
 * `loggedInUsers` and names the latest in `lastLoggedInUser` (checked against 1.0.129).
 */
export function copilotSignedIn(text) {
  const config = parse(text)
  if (!config || typeof config !== 'object') return false
  const users = config.loggedInUsers
  const last = config.lastLoggedInUser
  return (Array.isArray(users) && users.length > 0) || Boolean(last?.login)
}

/** Sets `storeTokenPlaintext` in the home's settings.json, keeping the settings already there. */
export async function useFileTokenStore(home) {
  const file = join(copilotDir(home), 'settings.json')
  const text = await readFile(file, 'utf8').catch(() => '')
  const settings = text ? parse(text) : {}
  // A settings.json that is not one JSON object is left as it is.
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  if (settings.storeTokenPlaintext === true) return
  await mkdir(copilotDir(home), { recursive: true, mode: 0o700 })
  await writeFile(
    file,
    `${JSON.stringify({ ...settings, storeTokenPlaintext: true }, null, 2)}\n`,
    { mode: 0o600 },
  )
}
