// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs. `mcode login --no-browser` prints a minimax.io page and its code, then
// polls until the user approves it there, so its page becomes a `browser` step with nothing
// to paste back. The CLI writes the credential to its auth directory in the agent's home;
// no frame carries it.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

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

/** The CLI writes this file while it waits too (`authorizing`): only another state is a login. */
async function signedIn(home) {
  try {
    const { status } = JSON.parse(await readFile(minimaxAuthFile(home), 'utf8'))

    return typeof status === 'string' && status !== 'authorizing'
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
  const child = spawn(executable, ['login', '--no-browser', '--region', 'global'], {
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let announced = false
  const collect = (chunk) => {
    if (announced) return
    output = (output + chunk.toString()).slice(-16_384)
    const page = loginPage(output)

    if (page) {
      announced = true
      emit(page)
    }
  }

  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const stop = () => child.kill('SIGKILL')
  const code = await new Promise((resolve) => {
    const timeout = setTimeout(stop, 15 * 60_000)

    signal?.addEventListener('abort', stop, { once: true })
    child.once('error', () => resolve(1))
    child.once('close', (exitCode) => {
      clearTimeout(timeout)
      resolve(exitCode)
    })
  })

  if (code !== 0 || !(await signedIn(home))) throw new Error('MiniMax Code login did not complete')
  emit({ type: 'authenticated' })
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
