import { execFile } from 'node:child_process'

/**
 * Ask the official CLI, without opening a conversation or reading its credentials. `agy models`
 * lists the models over the network, so a cold start or a slow connection can take longer than
 * ten seconds; a timeout still reads as unknown (null), never as signed out.
 */
export function antigravityStatus(executable = 'agy', env = process.env) {
  return new Promise((resolve) => {
    execFile(
      executable,
      ['models'],
      { env, timeout: 30_000, maxBuffer: 128 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve(true)
        const output = `${stdout}${stderr}`
        resolve(output.includes('Please sign in to view available models.') ? false : null)
      },
    )
  })
}
