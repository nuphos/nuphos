import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { readClaudeTokenUsage } from './agent-cli-usage.ts'
import { userDir } from './controller-types.ts'
import { ownsMachine } from './device-credential.ts'
import { FILE_LOGIN_ENV } from './providers.ts'

import type { AgentInstanceRecord } from './agent-instances.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { DeviceCredential } from './device-credential.ts'
import type { LocalAgentProvider } from './agent-cli.ts'

/**
 * Hands the Claude Code adapter the setup token chosen for it from what is shared with this
 * computer, read afresh for each session, so unsharing it stops new ones. The vault key stays with this
 * host; the adapter reaches this one item only, over a socket in a 0700 directory (on
 * Windows a pipe with a random name), and only with the key in its environment. `close` ends the socket and the connections it has open.
 */
export function serveVaultToken(read: () => Promise<string | null>) {
  const connections = new Set<net.Socket>()
  const key = randomBytes(32).toString('hex')
  const dir =
    process.platform === 'win32' ? null : mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-'))
  const pipe = dir
    ? path.join(dir, 'token.sock')
    : `\\\\.\\pipe\\nuphos-vault-${randomBytes(16).toString('hex')}`
  const server = net.createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(10_000, () => socket.destroy())
    socket.once('data', (chunk: Buffer) => {
      if (chunk.length !== key.length || !timingSafeEqual(chunk, Buffer.from(key))) {
        socket.destroy()

        return
      }
      void read()
        .catch(() => null)
        .then((token) => socket.end(token ?? ''))
    })
  })

  server.on('error', () => {
    /* Without it the adapter finds no token, as before. */
  })
  server.listen(pipe)
  server.unref()
  const remove = () => dir && rmSync(dir, { recursive: true, force: true })

  process.once('exit', remove)

  return {
    env: { NUPHOS_VAULT_SOCKET: pipe, NUPHOS_VAULT_KEY: key },
    close: () => {
      server.close()
      for (const socket of connections) socket.destroy()
      process.off('exit', remove)
      remove()
    },
  }
}

/** A Vault item shared with this computer, by its owner's id and its name. */
export type VaultRef = { owner: string; item: string }

/** Where an agent keeps the Vault item it signs in with, in the user's directory of its data. */
const refFile = (dir: string) => path.join(dir, 'vault-token.json')

/** The Vault item the agent whose user directory is `dir` signs in with, if any. */
export function readVaultRef(dir: string): VaultRef | undefined {
  try {
    const { owner, item } = JSON.parse(readFileSync(refFile(dir), 'utf8')) as Partial<VaultRef>

    return typeof owner === 'string' && typeof item === 'string' ? { owner, item } : undefined
  } catch {
    return undefined
  }
}

/** Keeps which item the agent signs in with, never its value; null lets it use its own login. */
export function writeVaultRef(dir: string, ref: VaultRef | null): void {
  if (!ref) {
    rmSync(refFile(dir), { force: true })

    return
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(refFile(dir), JSON.stringify(ref), { mode: 0o600 })
}

/**
 * Desktop 0.147–0.151 kept an added agent's Vault item in its record: it moves to the agent's
 * own directory, where the computer's own agent keeps one too.
 */
export function movedVaultRef(
  { vault, ...record }: AgentInstanceRecord,
  instanceDir: (id: string) => string,
  userId: string,
): AgentInstanceRecord {
  if (vault) writeVaultRef(userDir(instanceDir(record.instanceId), userId), vault)

  return record
}

/**
 * An agent's deps when its Claude Code signs in with a Vault item: the computer's own agent and
 * an added one alike, each by the item named in its own directory, read again at every start.
 */
export function withVaultToken(
  deps: LocalRuntimeControllerDeps,
  user: () => string | null,
): LocalRuntimeControllerDeps {
  const { vault } = deps

  if (!vault) return deps
  const ref = () => {
    const userId = user()

    return userId ? readVaultRef(userDir(deps.dataDir(), userId)) : undefined
  }
  const read = () => {
    const chosen = ref()

    return chosen ? readClaudeToken(vault, chosen) : Promise.resolve(null)
  }
  // Only Claude Code with a token is told of one: a socket in its environment means a token, and
  // the computer's other agents never see it. Each start gets a socket of its own, which answers
  // only while the account it was opened for is signed in, a read under way included, and
  // closes when it ends.
  const serve = (provider: LocalAgentProvider, env: NodeJS.ProcessEnv) => {
    const userId = user()

    if (provider !== 'claude-code' || !ref()) return { env }
    const current = () => user() === userId
    const socket = serveVaultToken(() =>
      current() ? read().then((token) => (current() ? token : null)) : Promise.resolve(null),
    )

    return { env: { ...env, ...socket.env }, close: socket.close }
  }

  return {
    ...deps,
    // The token has no scope for the usage API, so its windows are read from a message's headers.
    readUsage: async (provider, env) => {
      if (provider !== 'claude-code' || !ref()) return deps.readUsage(provider, env)
      const token = await read()

      return token ? readClaudeTokenUsage(token) : undefined
    },
    // Signed in while the chosen token is shared with this computer; the probe gets a socket that
    // closes once it is done.
    probeCli: async (provider, env, home) => {
      const served = serve(provider, env)
      const cli = await deps.probeCli(provider, served.env, home).finally(() => served.close?.())
      const chosen = provider === 'claude-code' && cli.installed ? ref() : undefined

      return chosen ? { ...cli, loggedIn: await claudeSignedIn(vault, chosen) } : cli
    },
    createProcess: () => {
      const process = deps.createProcess()
      let close: (() => void) | undefined

      process.onExit(() => close?.())

      return {
        ...process,
        start: (options) => {
          close?.()
          const served = serve(options.provider, options.env)

          close = served.close

          return process.start({ ...options, env: served.env }).catch((error: unknown) => {
            served.close?.()
            throw error
          })
        },
        stop: () => {
          close?.()

          return process.stop()
        },
        onExit: (listener) => process.onExit(listener),
      }
    },
  }
}

/**
 * What people share with this computer through the Vault: `vaults`, whose vaults it is in;
 * `items`, every item they share with it. `read` opens one item with this computer's key.
 */
export type ComputerVault = {
  list: () => Promise<{ vaults: string[]; items: { userId: string; name: string; item: string }[] }>
  read: (ref: VaultRef) => Promise<string>
}

/** What `nuphos vault get` says when the item is gone or no longer shared with this computer. */
export class VaultItemGone extends Error {}

/** How Claude Code's OAuth token, the one `claude setup-token` prints, begins. */
const CLAUDE_TOKEN_PREFIX = 'sk-ant-oat01-'

/** `ref`'s value while it is shared with this computer and a Claude Code token; null otherwise. */
export const readClaudeToken = (vault: ComputerVault, ref: VaultRef) =>
  vault
    .read(ref)
    .then((value) => (value.trim().startsWith(CLAUDE_TOKEN_PREFIX) ? value.trim() : null))
    .catch(() => null)

/**
 * Whether `ref` is a Claude Code token shared with this computer. A read that fails for another
 * reason (a timeout, no network) cannot tell, so it is null: a busy moment is not a sign-out.
 */
export const claudeSignedIn = (vault: ComputerVault, ref: VaultRef) =>
  vault.read(ref).then(
    (value) => value.trim().startsWith(CLAUDE_TOKEN_PREFIX),
    (error: unknown) => {
      if (error instanceof VaultItemGone) return false
      const reason = (error as { killed?: boolean }).killed ? 'timed out' : String(error)

      console.warn('[local-runtime] could not read the Vault token:', reason.replace(/\s+/gu, ' '))

      return null
    },
  )

/**
 * The Claude Code tokens shared with this computer, never their values: each item is opened
 * here, since only its value tells whether it is one.
 */
export async function claudeTokens(vault: ComputerVault) {
  const { vaults, items } = await vault.list()
  const tokens = await Promise.all(
    items.map(async ({ userId, name, item }) =>
      (await readClaudeToken(vault, { owner: userId, item }))
        ? [{ owner: userId, ownerName: name, item }]
        : [],
    ),
  )

  return { vaults, tokens: tokens.flat() }
}

/** `nuphos agent`'s deps for its agents: its own environment, and what is shared with it. */
export function agentHostDeps(computer: DeviceCredential | null) {
  const cli = process.env.NUPHOS_CLI_EXE ?? 'nuphos'
  const env = ownsMachine(computer) ? { ...process.env, ...FILE_LOGIN_ENV } : process.env

  return {
    userEnv: () => Promise.resolve(env),
    vault: computer ? cliVault(computer, cli) : undefined,
  }
}

/** A computer `nuphos agent` runs lists with its credential, and opens items with the CLI. */
export const cliVault = (
  computer: { apiUrl: string; credential: string },
  cli: string,
): ComputerVault => ({
  list: async () => {
    const response = await fetch(`${computer.apiUrl}/vault/computer/items`, {
      headers: { authorization: `Bearer ${computer.credential}` },
      signal: AbortSignal.timeout(10_000),
    })

    if (!response.ok) throw new Error(`The Vault did not answer (${response.status})`)

    return (await response.json()) as Awaited<ReturnType<ComputerVault['list']>>
  },
  read: async ({ owner, item }) => {
    try {
      const { stdout } = await promisify(execFile)(
        cli,
        ['vault', 'get', item, '--computer', '--user', owner],
        { encoding: 'utf8', timeout: 5000 },
      )

      return stdout.trim()
    } catch (error) {
      // The backend's 404 (`vault-computer.ts`) or a computer with no vault key, which the CLI
      // prints and exits 1 on, as opposed to a timeout or a crash.
      const stderr = (error as { stderr?: string }).stderr ?? ''

      if (stderr.includes('not shared with this computer') || stderr.includes('no vault key'))
        throw new VaultItemGone()
      throw error
    }
  },
})
