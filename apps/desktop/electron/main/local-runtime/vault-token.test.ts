import assert from 'node:assert/strict'
import net from 'node:net'
import test from 'node:test'

import { claudeTokens, cliVault, readClaudeToken, serveVaultToken } from './vault-token.ts'

import type { ComputerVault } from './vault-token.ts'

/** Asks as the adapter does (nuphosVaultToken in runtime/image/session-home.mjs). */
function nuphosVaultToken(env: Record<string, string>): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    const socket = net.connect(env.NUPHOS_VAULT_SOCKET ?? '', () =>
      socket.write(env.NUPHOS_VAULT_KEY ?? ''),
    )

    socket.on('data', (chunk: Buffer) => chunks.push(chunk))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8').trim() || null))
  })
}

test('the adapter gets the token as the host reads it now, and only with the key', async () => {
  let shared: string | null = 'sk-ant-oat01-fictional-host'
  let reads = 0
  const env = serveVaultToken(() => {
    reads += 1

    return Promise.resolve(shared)
  })

  assert.equal(await nuphosVaultToken(env), 'sk-ant-oat01-fictional-host')
  // Unshared: the next session asks again and gets nothing.
  shared = null
  assert.equal(await nuphosVaultToken(env), null)
  assert.equal(reads, 2)
  // A read that fails is no token; a wrong key never reaches the vault.
  const failing = serveVaultToken(() => Promise.reject(new Error('not shared')))

  assert.equal(await nuphosVaultToken(failing), null)
  assert.equal(await nuphosVaultToken({ ...env, NUPHOS_VAULT_KEY: 'x'.repeat(64) }), null)
  assert.equal(reads, 2)
})

const shared = {
  'alice/claude': 'sk-ant-oat01-fictional-alice\n',
  'alice/note': 'not a token',
  'bob/claude': 'sk-ant-oat01-fictional-bob',
} as Record<string, string>
const vault: ComputerVault = {
  list: () =>
    Promise.resolve({
      vaults: ['alice'],
      items: [
        { userId: 'alice', name: 'Alice', item: 'claude' },
        { userId: 'alice', name: 'Alice', item: 'note' },
        { userId: 'bob', name: 'Bob', item: 'claude' },
        { userId: 'bob', name: 'Bob', item: 'gone' },
      ],
    }),
  read: ({ owner, item }) => {
    const value = shared[`${owner}/${item}`]

    return value === undefined ? Promise.reject(new Error('not shared')) : Promise.resolve(value)
  },
}

test('only the items that are Claude Code tokens are offered, never their values', async () => {
  assert.deepEqual(await claudeTokens(vault), {
    vaults: ['alice'],
    tokens: [
      { owner: 'alice', ownerName: 'Alice', item: 'claude' },
      { owner: 'bob', ownerName: 'Bob', item: 'claude' },
    ],
  })
  assert.equal(
    await readClaudeToken(vault, { owner: 'alice', item: 'claude' }),
    'sk-ant-oat01-fictional-alice',
  )
  // Not a token, or no longer shared: not signed in.
  assert.equal(await readClaudeToken(vault, { owner: 'alice', item: 'note' }), null)
  assert.equal(await readClaudeToken(vault, { owner: 'bob', item: 'gone' }), null)
})

test('a computer lists with its own credential what is shared with it', async (t) => {
  const asked: { url: string; authorization?: string }[] = []
  let reply: Response = Response.json({ vaults: [], items: [] })

  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    asked.push({ url, authorization: (init.headers as Record<string, string>).authorization })

    return Promise.resolve(reply)
  })
  const cli = cliVault({ apiUrl: 'https://api.test', credential: 'nbx_test' }, 'nuphos')

  assert.deepEqual(await cli.list(), { vaults: [], items: [] })
  assert.deepEqual(asked, [
    { url: 'https://api.test/vault/computer/items', authorization: 'Bearer nbx_test' },
  ])
  reply = new Response('', { status: 503 })
  await assert.rejects(cli.list(), /503/u)
})
