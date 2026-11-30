import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * Hands the Claude Code adapter the setup token chosen for it from what is shared with this
 * computer, read afresh for each session, so unsharing it stops new ones. The vault key stays with this
 * host; the adapter reaches this one item only, over a socket in a 0700 directory (on
 * Windows a pipe with a random name), and only with the key in its environment.
 */
export function serveVaultToken(read: () => Promise<string | null>): Record<string, string> {
  const key = randomBytes(32).toString('hex')
  const dir =
    process.platform === 'win32' ? null : mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-'))
  const pipe = dir
    ? path.join(dir, 'token.sock')
    : `\\\\.\\pipe\\nuphos-vault-${randomBytes(16).toString('hex')}`
  const server = net.createServer((socket) => {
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
  if (dir) process.once('exit', () => rmSync(dir, { recursive: true, force: true }))

  return { NUPHOS_VAULT_SOCKET: pipe, NUPHOS_VAULT_KEY: key }
}

/** A Vault item shared with this computer, by its owner's id and its name. */
export type VaultRef = { owner: string; item: string }

/**
 * What people share with this computer through the Vault: `vaults`, whose vaults it is in;
 * `items`, every item they share with it. `read` opens one item with this computer's key.
 */
export type ComputerVault = {
  list: () => Promise<{ vaults: string[]; items: { userId: string; name: string; item: string }[] }>
  read: (ref: VaultRef) => Promise<string>
}

/** How Claude Code's OAuth token, the one `claude setup-token` prints, begins. */
const CLAUDE_TOKEN_PREFIX = 'sk-ant-oat01-'

/** `ref`'s value while it is shared with this computer and a Claude Code token; null otherwise. */
export const readClaudeToken = (vault: ComputerVault, ref: VaultRef) =>
  vault
    .read(ref)
    .then((value) => (value.trim().startsWith(CLAUDE_TOKEN_PREFIX) ? value.trim() : null))
    .catch(() => null)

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
export function agentHostDeps(computer: { apiUrl: string; credential: string } | null) {
  const cli = process.env.NUPHOS_CLI_EXE ?? 'nuphos'

  return {
    userEnv: () => Promise.resolve(process.env),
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
  read: async ({ owner, item }) =>
    (
      await promisify(execFile)(cli, ['vault', 'get', item, '--computer', '--user', owner], {
        encoding: 'utf8',
        timeout: 5000,
      })
    ).stdout.trim(),
})
