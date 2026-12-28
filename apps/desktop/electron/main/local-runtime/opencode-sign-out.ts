import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import { cmdShell } from '../../../../runtime/image/cmd-shell.mjs'

import { OPENCODE_AUTH_LIST, openCodeConnected, storedCredentials } from './agent-cli-opencode.ts'
import { locateAgentCli, run } from './agent-cli.ts'
import { agentCliEnv } from './config.ts'
import { terminateTree } from './process-tree.ts'

const START_TIMEOUT_MS = 30_000
const REQUEST_TIMEOUT_MS = 15_000

type Api = (method: string, route: string) => Promise<Response>

/** Runs `work` against OpenCode 2.x's own server, on loopback behind a password of its own. */
async function withOpenCodeServer<T>(
  file: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  work: (api: Api) => Promise<T>,
): Promise<T> {
  const password = randomBytes(24).toString('hex')
  // `--stdio` stops the server when its stdin closes, so it cannot outlive a Nuphos that is killed.
  const command = cmdShell(file, ['serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'])
  const child = spawn(command.file, command.args, {
    env: { ...env, OPENCODE_SERVER_PASSWORD: password },
    cwd,
    shell: command.shell,
    stdio: ['pipe', 'pipe', 'ignore'],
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
        const found = /"url":"(http:\/\/127\.0\.0\.1:\d+)"/u.exec(output)?.[1]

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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    )
  } finally {
    await terminateTree(child)
  }
}

/**
 * Logs OpenCode 2.x out of every login its database holds in this home, one at a time; its
 * sessions stay. The CLI cannot: `auth logout` takes one provider, and its `--standalone` server
 * is asked before it knows any. A removal that fails is left to the read after it. Whether a
 * login is still stored, or its list still names a connection (a key from the environment):
 * false also without OpenCode, undefined for a CLI with no JSON list (1.x). With `listOnly` it
 * logs nothing out.
 */
export async function logoutOpenCode(
  env: NodeJS.ProcessEnv,
  agentHome: string,
  listOnly = false,
): Promise<boolean | undefined> {
  const file = await locateAgentCli('opencode', env)

  if (!file) return false
  const runtimeEnv = agentCliEnv({ provider: 'opencode', env, agentHome, cliPath: file })
  const list = async () =>
    openCodeConnected(await run(file, OPENCODE_AUTH_LIST, runtimeEnv).catch(() => ''))

  if ((await list()) === undefined) return undefined
  const found = await storedCredentials(agentHome)

  if (found.length > 0 && !listOnly)
    await withOpenCodeServer(file, runtimeEnv, agentHome, async (api) => {
      for (const { id } of found) await api('DELETE', `/api/credential/${encodeURIComponent(id)}`)
    })

  return (await storedCredentials(agentHome)).length > 0 || (await list())
}
