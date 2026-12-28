// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs. `mcode login --no-browser` prints a sign-in page and its code, then polls
// until the user approves it: a `browser` step with nothing to paste back. No region is
// passed, so the CLI picks minimax.io or minimax.cn as it does in the user's terminal.
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { runBrowserLogin } from './browser-login.mjs'
import { minimaxHomeSignedIn } from './minimax-auth.mjs'
import { networkEnv } from './network-env.mjs'

// A computer running MiniMax Code as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const MCODE = process.env.NUPHOS_AGENT_EXECUTABLE || 'mcode'

/** The sign-in page in the CLI's output. */
export function loginPage(output) {
  const url = /https:\/\/account\.minimax\.(?:io|cn)\/oauth-authorize\?\S+/u.exec(
    stripVTControlCharacters(output),
  )?.[0]

  return url ? { type: 'browser', url } : null
}

export async function runMinimaxLogin({
  executable = MCODE,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  await runBrowserLogin({
    executable,
    args: ['login', '--no-browser'],
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      ...networkEnv(),
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    page: loginPage,
    finished: () => minimaxHomeSignedIn(home),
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
