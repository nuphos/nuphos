// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs after one `choose` of the account's region, which the CLI would otherwise
// guess from the time zone. `mcode login --no-browser` then prints a sign-in page and its code
// and polls until the user approves it: a `browser` step with nothing to paste back.
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { runBrowserLogin } from './browser-login.mjs'
import { MINIMAX_REGION_FILE, minimaxRegionSignedIn } from './minimax-auth.mjs'
import { networkEnv } from './network-env.mjs'

// A computer running MiniMax Code as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const MCODE = process.env.NUPHOS_AGENT_EXECUTABLE || 'mcode'

// `state` is the CLI's name for the region in its directories and preference file.
const REGIONS = [
  { value: 'global', label: 'MiniMax global (minimax.io)', state: 'en' },
  { value: 'cn', label: 'MiniMax China (minimax.cn)', state: 'cn' },
]

/** Records the region for the agent, replacing a link to the terminal's file, not writing it. */
async function rememberRegion(home, region) {
  const file = join(home, MINIMAX_REGION_FILE)

  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(`${file}.nuphos`, JSON.stringify({ version: 1, regions: { prod: region } }), {
    mode: 0o600,
  })
  await rename(`${file}.nuphos`, file)
}

const option = ({ value, label }) => ({ value, label })

/** The sign-in page in the CLI's output. */
export function loginPage(output) {
  const url = /https:\/\/account\.minimax\.(?:io|cn)\/oauth-authorize\?\S+/u.exec(
    stripVTControlCharacters(output),
  )?.[0]

  return url ? { type: 'browser', url } : null
}

export async function runMinimaxLogin({
  lines,
  executable = MCODE,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
}) {
  emit({ type: 'choose', message: 'Sign in to MiniMax Code', options: REGIONS.map(option) })
  const { value: answer, done } = await lines.next()
  const region = REGIONS.find(({ value }) => !done && value === answer.trim())

  if (!region) throw new Error('No region chosen')
  await runBrowserLogin({
    executable,
    args: ['login', '--no-browser', '--region', region.value],
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      ...networkEnv(),
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    page: loginPage,
    finished: async () => {
      if (!minimaxRegionSignedIn(home, region.state)) return false
      await rememberRegion(home, region.state)

      return true
    },
    failure: 'MiniMax Code login did not complete',
    emit,
    signal,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()
  const input = createInterface({ input: process.stdin })

  controller.signal.addEventListener('abort', () => input.close())

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    const lines = input[Symbol.asyncIterator]()

    await runMinimaxLogin({ lines, signal: controller.signal })
  } catch {
    // Provider output can contain sensitive values; report only a fixed reason.
    process.stdout.write(`${JSON.stringify({ type: 'error', reason: 'failed' })}\n`)
    process.exitCode = 1
  } finally {
    input.close()
  }
}
