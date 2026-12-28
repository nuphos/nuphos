import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import { cmdShell } from '../../../../runtime/image/cmd-shell.mjs'

import { OPENCODE_AUTH_LIST, openCodeConnected, openCodeCredentials } from './agent-cli-opencode.ts'
import { locateAgentCli, run } from './agent-cli.ts'
import { agentCliEnv } from './config.ts'
import { terminateTree } from './process-tree.ts'

const START_TIMEOUT_MS = 30_000
const CATALOG_TIMEOUT_MS = 15_000
const CATALOG_POLL_MS = 150

type Api = (method: string, route: string) => Promise<Response>

/** Runs `work` against OpenCode 2.x's own server, on loopback behind a password of its own. */
async function withOpenCodeServer<T>(
  file: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  work: (api: Api) => Promise<T>,
): Promise<T> {
  const password = randomBytes(24).toString('hex')
  const command = cmdShell(file, ['serve', '--hostname', '127.0.0.1', '--port', '0'])
  const child = spawn(command.file, command.args, {
    env: { ...env, OPENCODE_SERVER_PASSWORD: password },
    cwd,
    shell: command.shell,
    stdio: ['ignore', 'pipe', 'ignore'],
  })

  try {
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(reject, START_TIMEOUT_MS, new Error('OpenCode server did not start'))
      let output = ''

      const failed = () => {
        clearTimeout(timer)
        reject(new Error('OpenCode server exited'))
      }

      child.once('error', failed)
      child.once('exit', failed)
      child.stdout.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-4096)
        const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/u.exec(output)?.[1]

        if (!found) return
        clearTimeout(timer)
        resolve(found)
      })
    })
    const credentials = Buffer.from(`opencode:${password}`).toString('base64')

    return await work((method, route) =>
      fetch(`${base}${route}`, {
        method,
        headers: { authorization: `Basic ${credentials}` },
        signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
      }),
    )
  } finally {
    await terminateTree(child)
  }
}

/**
 * The server's integrations, as `auth list` prints them. It answers with none until its provider
 * catalog has loaded, so an empty one is asked again and never counts as signed out.
 */
async function integrations(api: Api): Promise<string> {
  const deadline = Date.now() + CATALOG_TIMEOUT_MS

  while (Date.now() < deadline) {
    const { data } = (await (await api('GET', '/api/integration')).json()) as { data?: unknown[] }

    if (data?.length) return JSON.stringify(data)
    await new Promise((resolve) => setTimeout(resolve, CATALOG_POLL_MS))
  }
  throw new Error('OpenCode listed no providers')
}

/**
 * Logs OpenCode 2.x out of every provider credential its database holds in this home, one at a
 * time; its sessions stay. It asks a server it keeps running: the CLI's own `--standalone` one
 * is asked before the catalog loads, lists nothing and knows no provider to log out. A removal
 * that fails is left to the list read after it. Whether a provider is still connected: false also
 * without OpenCode, undefined for a CLI with no JSON list (1.x). With `listOnly` it logs nothing
 * out.
 */
export async function logoutOpenCode(
  env: NodeJS.ProcessEnv,
  agentHome: string,
  listOnly = false,
): Promise<boolean | undefined> {
  const file = await locateAgentCli('opencode', env)

  if (!file) return false
  const runtimeEnv = agentCliEnv({ provider: 'opencode', env, agentHome, cliPath: file })
  const printed = await run(file, OPENCODE_AUTH_LIST, runtimeEnv).catch(() => '')

  if (openCodeConnected(printed) === undefined) return undefined

  return withOpenCodeServer(file, runtimeEnv, agentHome, async (api) => {
    const found = listOnly ? [] : openCodeCredentials(await integrations(api))

    for (const { credential } of found)
      await api('DELETE', `/api/credential/${encodeURIComponent(credential)}`)

    return openCodeConnected(await integrations(api))
  })
}
