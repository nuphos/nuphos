import { execFile } from 'node:child_process'

import { withProvider } from './antigravity-provider.mjs'

/** `agy models` alone can take over 10 s, longer when Google's backend is slow. 25 s still fits
 *  in the 45 s the backend waits for a sign-in to be committed. `agy` can keep running for about
 *  a minute after SIGTERM, so a check that runs out of time is ended with SIGKILL. */
const ANTIGRAVITY_STATUS_TIMEOUT_MS = 25_000

/** Ask the official CLI, without opening a conversation or reading its credentials. */
export function antigravityStatus(executable = 'agy', env = process.env) {
  return new Promise((resolve) => {
    execFile(
      executable,
      ['models'],
      {
        env: withProvider(env),
        timeout: ANTIGRAVITY_STATUS_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 128 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(true)
        const output = `${stdout}${stderr}`
        resolve(output.includes('Please sign in to view available models.') ? false : null)
      },
    )
  })
}
