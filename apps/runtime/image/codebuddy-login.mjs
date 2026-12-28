// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs. CodeBuddy accounts are WeChat ones or Google/GitHub ones, each with its
// own site, so this first asks which; stdin carries the answer as one line. CodeBuddy Code
// signs in over its own ACP server: `authenticate` finds no browser to open, polls, and
// sends the page it waits on as a `_codebuddy.ai/authUrl` notification, so that page becomes
// a `browser` step with nothing to paste back. The CLI writes the credential to a file in
// the agent's home; no frame carries it.
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

import { networkEnv } from './network-env.mjs'

// A computer running CodeBuddy as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const CODEBUDDY = process.env.NUPHOS_AGENT_EXECUTABLE || 'codebuddy'
// The `authMethods` ids of CodeBuddy Code's ACP server. Its company sign-ins (`iOA`,
// `selfhosted`) are not offered.
const METHODS = [
  { value: 'internal', label: 'WeChat', hint: 'copilot.tencent.com' },
  { value: 'external', label: 'Google / GitHub', hint: 'codebuddy.ai' },
]
// The page comes within seconds of asking. When the site does not answer, the CLI waits on
// without a word, so its silence ends here rather than with the whole sign-in.
const PAGE_TIMEOUT = 60_000

class LoginError extends Error {
  constructor(message, reason = 'failed') {
    super(message)
    this.reason = reason
  }
}

/** Where CodeBuddy Code keeps its login in `home`: its data directory under the OS home. */
export function codebuddyAuthFile(home, platform = process.platform) {
  const data =
    platform === 'darwin' ? join('Library', 'Application Support') : join('.local', 'share')

  return join(
    home,
    data,
    'CodeBuddyExtension',
    'Data',
    'Public',
    'auth',
    'Tencent-Cloud.coding-copilot.info',
  )
}

/** The sign-in page in one line of the CLI's ACP output. */
export function loginPage(line) {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return null
  }
  const url = frame?.method === '_codebuddy.ai/authUrl' ? frame.params?.authUrl : undefined

  return typeof url === 'string' && url.startsWith('https://') ? { type: 'browser', url } : null
}

export async function runCodeBuddyLogin({
  lines,
  executable = CODEBUDDY,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
  pageTimeout = PAGE_TIMEOUT,
}) {
  emit({ type: 'choose', message: 'How do you want to sign in to CodeBuddy?', options: METHODS })
  const cancelled = new Promise((resolve) => {
    if (signal?.aborted) resolve({ done: true })
    signal?.addEventListener('abort', () => resolve({ done: true }), { once: true })
  })
  const { value, done } = await Promise.race([lines.next(), cancelled])
  const methodId = done ? undefined : value.trim()

  if (!METHODS.some((method) => method.value === methodId)) throw new LoginError('No choice')
  const child = spawn(executable, ['--acp'], {
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      ...networkEnv(),
      HOME: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const send = (id, method, params) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  let waiting
  let asked = false
  let announced = false
  const signedIn = new Promise((resolve) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const page = announced ? null : loginPage(line)

      if (page) {
        announced = true
        clearTimeout(waiting)
        emit(page)
      }
      let reply
      try {
        reply = JSON.parse(line)
      } catch {
        return
      }
      if (reply.id === 1) {
        asked = true
        send(2, 'authenticate', { methodId })
      }
      if (reply.id === 2) resolve(!reply.error)
    })
    const fail = () => resolve(false)

    child.once('error', fail)
    child.once('close', fail)
    // Not left to `close`, which also waits for any process the CLI started that still
    // holds its stdout.
    waiting = setTimeout(fail, pageTimeout)
    signal?.addEventListener('abort', fail, { once: true })
  })

  child.stdin.on('error', () => {})
  send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  const ok = await signedIn

  clearTimeout(waiting)
  child.kill('SIGKILL')
  child.stdout.destroy()
  // Refused or silent before there was a page: the CLI could not reach the site it asks.
  // The reason names the choice, so the app can name the site to check.
  if (!ok && asked && !announced && !signal?.aborted)
    throw new LoginError('CodeBuddy sent no sign-in page', `codebuddy_no_page_${methodId}`)
  const credential = await stat(codebuddyAuthFile(home)).catch(() => null)

  if (!ok || !credential?.isFile() || credential.size === 0)
    throw new LoginError('CodeBuddy login did not complete')
  emit({ type: 'authenticated' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  setTimeout(() => controller.abort(), 15 * 60_000).unref()
  try {
    const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()

    await runCodeBuddyLogin({ lines, signal: controller.signal })
  } catch (error) {
    // Provider output can contain sensitive values; report only a fixed reason.
    const reason = error instanceof LoginError ? error.reason : 'failed'

    process.stdout.write(`${JSON.stringify({ type: 'error', reason })}\n`)
    process.exitCode = 1
  }
  // Still open for an answer, stdin would keep this process alive.
  process.stdin.destroy()
}
