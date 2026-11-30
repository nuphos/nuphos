// Run through OpenAB's operator-gated `_openab/runtime/login`, with the frames of
// cursor-login.mjs. CodeBuddy Code signs in over its own ACP server: `authenticate` finds
// no browser to open, polls, and sends the copilot.tencent.com page it waits on as a
// `_codebuddy.ai/authUrl` notification, so that page becomes a `browser` step with nothing
// to paste back. The CLI writes the credential to a file in the agent's home; no frame
// carries it.
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

// A computer running CodeBuddy as a local agent names its own CLI and home.
const HOME = process.env.NUPHOS_AGENT_HOME || process.env.HOME || '/home/node'
const CODEBUDDY = process.env.NUPHOS_AGENT_EXECUTABLE || 'codebuddy'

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
  executable = CODEBUDDY,
  home = HOME,
  emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`),
  signal,
} = {}) {
  const child = spawn(executable, ['--acp'], {
    // Not the gateway's environment: no transport keys or session tokens.
    env: {
      HOME: home,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      TERM: 'dumb',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: true,
  })
  const send = (id, method, params) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  let announced = false
  const signedIn = new Promise((resolve) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const page = announced ? null : loginPage(line)

      if (page) {
        announced = true
        emit(page)
      }
      let reply
      try {
        reply = JSON.parse(line)
      } catch {
        return
      }
      // WeChat: the sign-in CodeBuddy and WorkBuddy accounts use.
      if (reply.id === 1) send(2, 'authenticate', { methodId: 'internal' })
      if (reply.id === 2) resolve(!reply.error)
    })
    child.once('error', () => resolve(false))
    child.once('close', () => resolve(false))
  })
  const stop = () => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {
      /* Already gone. */
    }
  }
  const timeout = setTimeout(stop, 15 * 60_000)

  signal?.addEventListener('abort', stop, { once: true })
  child.stdin.on('error', () => {})
  send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  const ok = await signedIn

  clearTimeout(timeout)
  stop()
  const credential = await stat(codebuddyAuthFile(home)).catch(() => null)

  if (!ok || !credential?.isFile() || credential.size === 0)
    throw new Error('CodeBuddy login did not complete')
  emit({ type: 'authenticated' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()

  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => controller.abort())
  process.stdout.on('error', () => controller.abort())
  try {
    await runCodeBuddyLogin({ signal: controller.signal })
  } catch {
    // Provider output can contain sensitive values; report only a fixed reason.
    process.stdout.write(`${JSON.stringify({ type: 'error', reason: 'failed' })}\n`)
    process.exitCode = 1
  }
}
