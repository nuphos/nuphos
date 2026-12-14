import { execFile } from 'node:child_process'

/**
 * Ask the official CLI, without opening a conversation or reading its credentials. `agy models`
 * lists the models over the network, so a slow start can take longer than ten seconds. The limit
 * stays under the 12 s openab gives this command (and the Desktop's 15 s probe), so it never
 * outlives its caller. A timeout still reads as unknown (null), never as signed out.
 */
export function antigravityStatus(executable = 'agy', env = process.env) {
  return new Promise((resolve) => {
    execFile(
      executable,
      ['models'],
      { env, timeout: 11_000, maxBuffer: 128 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve(true)
        const output = `${stdout}${stderr}`
        resolve(output.includes('Please sign in to view available models.') ? false : null)
      },
    )
  })
}
