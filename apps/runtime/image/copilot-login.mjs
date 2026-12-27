// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// grok-login.mjs. `copilot login --device-code` prints GitHub's device page and a one-time
// code, then polls until the user enters the code there, so it becomes a `device` step. The
// CLI writes the login to `config.json` in the agent's `.copilot` (the file store, not the
// system keychain every home on the computer shares; copilot-auth.mjs); no frame carries it.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { runBrowserLogin } from './browser-login.mjs'
import {
  copilotConfigFile,
  copilotDir,
  copilotSignedIn,
  useFileTokenStore,
} from './copilot-auth.mjs'
import { networkEnv } from './network-env.mjs'

export const VERIFICATION_URI = 'https://github.com/login/device'
// A computer running GitHub Copilot as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const COPILOT = process.env.NUPHOS_AGENT_EXECUTABLE || 'copilot'

/** GitHub's device page and the code `copilot login --device-code` asks the user to enter. */
export function deviceCodePrompt(output) {
  const userCode =
    /https:\/\/github\.com\/login\/device\b[^\n]*?\bcode\s+([A-Z0-9]{4}-[A-Z0-9]{4})\b/u.exec(
      stripVTControlCharacters(output),
    )?.[1]

  return userCode ? { type: 'device', verificationUri: VERIFICATION_URI, userCode } : null
}

export async function runCopilotLogin({
  executable = COPILOT,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  await useFileTokenStore(home)
  await runBrowserLogin({
    executable,
    args: ['login', '--device-code'],
    // Not the gateway's environment: no transport keys, session tokens or GitHub tokens, which
    // Copilot would use in place of the login being made.
    env: {
      ...networkEnv(),
      HOME: home,
      USERPROFILE: home,
      COPILOT_HOME: copilotDir(home),
      COPILOT_AUTO_UPDATE: 'false',
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
      NO_COLOR: '1',
    },
    page: deviceCodePrompt,
    finished: async () =>
      copilotSignedIn(await readFile(copilotConfigFile(home), 'utf8').catch(() => '')),
    failure: 'GitHub Copilot login did not complete',
    emit,
    signal,
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    await runCopilotLogin({ signal: controller.signal })
  } catch {
    // Provider output can contain sensitive values; report only a fixed reason.
    process.stdout.write(`${JSON.stringify({ type: 'error', reason: 'failed' })}\n`)
    process.exitCode = 1
  }
}
