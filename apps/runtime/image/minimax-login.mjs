// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs. `mcode login --no-browser` prints a minimax.io page and its code, then
// polls until the user approves it there, so its page becomes a `browser` step with nothing
// to paste back. The CLI writes the credential to its auth directory in the agent's home;
// no frame carries it.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { runBrowserLogin } from './browser-login.mjs'

// A computer running MiniMax Code as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const MCODE = process.env.NUPHOS_AGENT_EXECUTABLE || 'mcode'

/** Where `mcode login --region global` keeps its login in `home`. */
export const minimaxAuthFile = (home) =>
  join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public', 'auth-state.json')

/** The sign-in page in the CLI's output. */
export function loginPage(output) {
  const url = /https:\/\/account\.minimax\.io\/oauth-authorize\?\S+/u.exec(
    stripVTControlCharacters(output),
  )?.[0]

  return url ? { type: 'browser', url } : null
}

/**
 * Whether `auth-state.json`'s text is a login. The CLI writes the file while it waits too
 * (`authorizing`) and leaves it after a cancel; `authenticated` is its state for a login, and
 * `refreshing` one that is renewing its token. Its other states (`anonymous`, `expired`, `error`,
 * `logging_out`, ...) hold no usable login.
 */
export function minimaxSignedIn(text) {
  try {
    const { status } = JSON.parse(text)

    return status === 'authenticated' || status === 'refreshing'
  } catch {
    return false
  }
}

export async function runMinimaxLogin({
  executable = MCODE,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  await runBrowserLogin({
    executable,
    args: ['login', '--no-browser', '--region', 'global'],
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    page: loginPage,
    finished: async () =>
      minimaxSignedIn(await readFile(minimaxAuthFile(home), 'utf8').catch(() => '')),
    failure: 'MiniMax Code login did not complete',
    emit,
    signal,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    await runMinimaxLogin({ signal: controller.signal })
  } catch {
    // Provider output can contain sensitive values; report only a fixed reason.
    process.stdout.write(`${JSON.stringify({ type: 'error', reason: 'failed' })}\n`)
    process.exitCode = 1
  }
}
