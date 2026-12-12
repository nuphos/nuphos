// The part of a `*-login.mjs` wrapper that does not depend on the vendor: run the CLI's login
// command, turn the page it prints into one `browser` frame, wait for the user to approve it
// there, then emit `authenticated` only when `finished` says the login is really on disk.
// No frame carries the credential.
import { spawn } from 'node:child_process'

/**
 * @param {object} options
 * @param {string} options.executable the vendor CLI
 * @param {string[]} options.args its login command
 * @param {Record<string, string>} options.env the whole environment it runs with
 * @param {(output: string) => object | null} options.page the browser frame in its output, if any
 * @param {() => Promise<boolean>} options.finished whether the login is complete on disk
 * @param {string} options.failure the error message when it is not
 */
export async function runBrowserLogin({
  executable,
  args,
  env,
  page,
  finished,
  failure,
  emit,
  signal,
}) {
  const child = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let announced = false
  const collect = (chunk) => {
    if (announced) return
    output = (output + chunk.toString()).slice(-16_384)
    const frame = page(output)

    if (frame) {
      announced = true
      emit(frame)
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

  if (code !== 0 || !(await finished())) throw new Error(failure)
  emit({ type: 'authenticated' })
}
