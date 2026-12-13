// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// opencode-login.mjs. `cursor-agent login` prints a cursor.com page and polls until the
// user approves it there, so its page becomes a `browser` step with nothing to paste back.
// The CLI writes the credential to its auth.json in the agent's home (the file store, not
// a system keychain, which every home on the computer shares); no frame carries it.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { runBrowserLogin } from './browser-login.mjs'
import { networkEnv } from './network-env.mjs'

// A computer running Cursor as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const CURSOR = process.env.NUPHOS_AGENT_EXECUTABLE || 'cursor-agent'

/** Where the Cursor CLI keeps its login in `home` with the file store. */
export function cursorAuthFile(home, platform = process.platform) {
  return platform === 'darwin'
    ? join(home, '.cursor', 'auth.json')
    : join(home, '.config', 'cursor', 'auth.json')
}

/** The environment every Cursor CLI process runs with: its login in `home`, as a file. */
export function cursorEnv(home) {
  return { AGENT_CLI_CREDENTIAL_STORE: 'file', HOME: home }
}

/** The cursor.com page `cursor-agent login` asks the user to open. */
export function loginPage(output) {
  const url = /https:\/\/cursor\.com\/loginDeepControl\?\S+/u.exec(
    stripVTControlCharacters(output),
  )?.[0]
  return url ? { type: 'browser', url } : null
}

export async function runCursorLogin({
  executable = CURSOR,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  await runBrowserLogin({
    executable,
    args: ['login'],
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      ...networkEnv(),
      ...cursorEnv(home),
      USERPROFILE: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      NO_OPEN_BROWSER: '1',
      TERM: 'dumb',
    },
    page: loginPage,
    finished: async () => {
      const credential = await stat(cursorAuthFile(home)).catch(() => null)

      return Boolean(credential?.isFile() && credential.size > 0)
    },
    failure: 'Cursor login did not complete',
    emit,
    signal,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    await runCursorLogin({ signal: controller.signal })
  } catch {
    // Provider output can contain sensitive values; report only a fixed reason.
    process.stdout.write(`${JSON.stringify({ type: 'error', reason: 'failed' })}\n`)
    process.exitCode = 1
  }
}
