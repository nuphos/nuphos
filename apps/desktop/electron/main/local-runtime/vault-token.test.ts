import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  agentHostDeps,
  claudeTokens,
  cliVault,
  readClaudeToken,
  serveVaultToken,
  VaultItemGone,
  withVaultToken,
  writeVaultRef,
} from './vault-token.ts'

import type { AgentCliStatus } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'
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
  const { env } = serveVaultToken(() => {
    reads += 1

    return Promise.resolve(shared)
  })

  assert.equal(await nuphosVaultToken(env), 'sk-ant-oat01-fictional-host')
  // Unshared: the next session asks again and gets nothing.
  shared = null
  assert.equal(await nuphosVaultToken(env), null)
  assert.equal(reads, 2)
  // A read that fails is no token; a wrong key never reaches the vault.
  const failing = serveVaultToken(() => Promise.reject(new Error('not shared'))).env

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

test('only Claude Code starts with the token its directory names, while it is shared', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-ref-'))
  const dir = path.join(root, 'users', 'u1')
  const present = { installed: true, loggedIn: false, path: '/bin/claude' } as AgentCliStatus
  const started: Record<string, NodeJS.ProcessEnv> = {}
  const probed: Record<string, NodeJS.ProcessEnv> = {}
  let shared = true

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const deps = withVaultToken(
    {
      dataDir: () => root,
      userEnv: () => Promise.resolve({ PATH: '/bin' }),
      probeCli: (provider: string, env: NodeJS.ProcessEnv) => {
        probed[provider] = env

        return Promise.resolve(present)
      },
      createProcess: () => ({
        start: (options: { provider: string; env: NodeJS.ProcessEnv }) => {
          started[options.provider] = options.env

          return Promise.resolve({})
        },
        stop: () => Promise.resolve(),
        onExit: () => () => {},
      }),
      vault: {
        list: () => Promise.resolve({ vaults: [], items: [] }),
        read: () =>
          shared ? Promise.resolve('sk-ant-oat01-fictional') : Promise.reject(new VaultItemGone()),
      },
    } as unknown as LocalRuntimeControllerDeps,
    () => 'u1',
  )
  const start = (provider: string) =>
    deps.createProcess().start({ provider, env: { PATH: '/bin' } } as never)

  // Its own login: told of no token.
  assert.deepEqual(await deps.probeCli('claude-code', {}, undefined), present)
  await start('claude-code')
  assert.equal(started['claude-code']?.NUPHOS_VAULT_SOCKET, undefined)
  writeVaultRef(dir, { owner: 'alice', item: 'claude' })
  // The environment every agent shares never holds it.
  assert.deepEqual(await deps.userEnv(), { PATH: '/bin' })
  await start('claude-code')
  await start('codex')
  const env = started['claude-code'] ?? {}

  assert.equal(env.PATH, '/bin')
  assert.equal(typeof env.NUPHOS_VAULT_SOCKET, 'string')
  assert.match(env.NUPHOS_VAULT_KEY ?? '', /^[0-9a-f]{64}$/u)
  assert.deepEqual(started.codex, { PATH: '/bin' })
  // Its own home holds no login: the token is its sign-in. Other agents keep their own.
  assert.deepEqual(await deps.probeCli('claude-code', {}, undefined), {
    ...present,
    loggedIn: true,
  })
  // The probe is told of a socket of its own, closed once it is done.
  const probe = probed['claude-code'] as Record<string, string>

  assert.equal(typeof probe.NUPHOS_VAULT_SOCKET, 'string')
  assert.notEqual(probe.NUPHOS_VAULT_KEY, env.NUPHOS_VAULT_KEY)
  assert.equal(await nuphosVaultToken(probe), null)
  assert.deepEqual(await deps.probeCli('codex', {}, undefined), present)
  assert.deepEqual(probed.codex, {})
  // Unshared or revoked: not signed in.
  shared = false
  assert.deepEqual(await deps.probeCli('claude-code', {}, undefined), {
    ...present,
    loggedIn: false,
  })
  writeVaultRef(dir, null)
  await start('claude-code')
  assert.equal(started['claude-code']?.NUPHOS_VAULT_SOCKET, undefined)
  assert.deepEqual(await deps.probeCli('claude-code', {}, undefined), present)
})

test('a Vault read that fails for another reason leaves the sign-in unknown', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-flaky-'))
  const present = { installed: true, loggedIn: false, path: '/bin/claude' } as AgentCliStatus
  const reads: (() => Promise<string>)[] = [
    () => Promise.reject(Object.assign(new Error('timed out'), { killed: true })),
    () => Promise.reject(new Error('Could not reach Nuphos')),
    () => Promise.resolve('not a token'),
    () => Promise.reject(new VaultItemGone()),
    () => Promise.resolve('sk-ant-oat01-fictional'),
  ]

  t.after(() => rmSync(root, { recursive: true, force: true }))
  t.mock.method(console, 'warn', () => {})
  writeVaultRef(path.join(root, 'users', 'u1'), { owner: 'alice', item: 'claude' })
  const deps = withVaultToken(
    {
      dataDir: () => root,
      probeCli: () => Promise.resolve(present),
      createProcess: () => ({}),
      vault: {
        list: () => Promise.resolve({ vaults: [], items: [] }),
        read: () => reads.shift()!(),
      },
    } as unknown as LocalRuntimeControllerDeps,
    () => 'u1',
  )
  const states = []

  for (let i = 0; i < 5; i++) {
    const cli = await deps.probeCli('claude-code', {}, undefined)

    assert.ok(cli.installed)
    states.push(cli.loggedIn)
  }
  // A failed read cannot tell; only a value that is no token, or an item no longer shared, is out.
  assert.deepEqual(states, [null, null, false, false, true])
})

test('the CLI vault tells an item that is gone from a read that failed', async (t) => {
  if (process.platform === 'win32') return t.skip('needs a shell script')
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-cli-'))
  const fake = (name: string, body: string) => {
    const file = path.join(root, name)

    writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 })

    return cliVault({ apiUrl: 'https://api.test', credential: 'nbx_test' }, file)
  }
  const ref = { owner: 'alice', item: 'claude' }

  t.after(() => rmSync(root, { recursive: true, force: true }))
  await assert.rejects(
    fake(
      'gone',
      'echo "nuphos: Item not found, or not shared with this computer" >&2; exit 1',
    ).read(ref),
    VaultItemGone,
  )
  await assert.rejects(
    fake('down', 'echo "nuphos: Could not reach Nuphos: timed out" >&2; exit 1').read(ref),
    (error) => !(error instanceof VaultItemGone),
  )
  await assert.rejects(
    fake('nokey', 'echo "nuphos: this computer has no vault key: add it" >&2; exit 1').read(ref),
    VaultItemGone,
  )
  assert.equal(await fake('ok', 'echo sk-ant-oat01-fictional').read(ref), 'sk-ant-oat01-fictional')
})

test('a Vault token reports usage from its own windows, other cases keep the default reader', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vault-usage-'))
  const realFetch = globalThis.fetch
  let auth: string | undefined

  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    auth = (init?.headers as Record<string, string>).authorization

    return Promise.resolve(
      new Response('{}', {
        headers: {
          'anthropic-ratelimit-unified-5h-utilization': '0.5',
          'anthropic-ratelimit-unified-5h-reset': '1796000000',
        },
      }),
    )
  }) as typeof fetch
  try {
    const deps = withVaultToken(
      {
        dataDir: () => root,
        readUsage: () => Promise.resolve('default'),
        vault: {
          list: () => Promise.resolve({ vaults: [], items: [] }),
          read: () => Promise.resolve('sk-ant-oat01-fictional'),
        },
      } as unknown as LocalRuntimeControllerDeps,
      () => 'u1',
    )

    assert.equal(await deps.readUsage('claude-code', {}), 'default')
    writeVaultRef(path.join(root, 'users', 'u1'), { owner: 'alice', item: 'claude' })
    assert.equal(await deps.readUsage('codex', {}), 'default')
    assert.deepEqual(await deps.readUsage('claude-code', {}), {
      five_hour: { utilization: 50, resets_at: '2026-11-30T00:53:20.000Z' },
    })
    assert.equal(auth, 'Bearer sk-ant-oat01-fictional')
  } finally {
    globalThis.fetch = realFetch
    rmSync(root, { recursive: true, force: true })
  }
})

/** Claude Code agents of `deps`, as the controller starts them, with what each was handed. */
function agentsOf(root: string, user: () => string | null) {
  type Started = { env: Record<string, string>; exit: () => void; stop: () => Promise<void> }
  const agents: Started[] = []
  let fail = false
  let hold: Promise<void> | undefined
  const deps = withVaultToken(
    {
      dataDir: () => root,
      probeCli: () => Promise.resolve({ installed: true, loggedIn: false, path: '/bin/claude' }),
      createProcess: () => {
        const listeners = new Set<(code: number | null) => void>()

        return {
          start: (options: { env: Record<string, string> }) => {
            const agent = agents.at(-1)

            if (agent) agent.env = options.env

            return fail ? Promise.reject(new Error('did not come up')) : Promise.resolve({})
          },
          stop: () => Promise.resolve(),
          onExit: (listener: (code: number | null) => void) => {
            listeners.add(listener)

            return () => listeners.delete(listener)
          },
          exit: () => {
            for (const listener of listeners) listener(1)
          },
        }
      },
      vault: {
        list: () => Promise.resolve({ vaults: [], items: [] }),
        read: async ({ item }: { item: string }) => {
          await hold

          return `sk-ant-oat01-${item}`
        },
      },
    } as unknown as LocalRuntimeControllerDeps,
    user,
  )

  return {
    start: async () => {
      const process = deps.createProcess() as ReturnType<typeof deps.createProcess> & {
        exit: () => void
      }
      const agent: Started = { env: {}, exit: () => process.exit(), stop: () => process.stop() }

      agents.push(agent)
      await process
        .start({ provider: 'claude-code', env: { PATH: '/bin' } } as never)
        .catch(() => {})

      return agent
    },
    failing: (value: boolean) => {
      fail = value
    },
    holding: (value: Promise<void> | undefined) => {
      hold = value
    },
  }
}

test('a token key reads only for the account it was handed out for', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-account-'))
  let userId: string | null = 'u1'

  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeVaultRef(path.join(root, 'users', 'u1'), { owner: 'alice', item: 'first' })
  writeVaultRef(path.join(root, 'users', 'u2'), { owner: 'bob', item: 'second' })
  const agents = agentsOf(root, () => userId)
  const first = await agents.start()

  assert.equal(await nuphosVaultToken(first.env), 'sk-ant-oat01-first')
  // Another account signs in: the first key reads nothing, not the second account's token, and
  // the switch stops the agent.
  userId = 'u2'
  assert.equal(await nuphosVaultToken(first.env), null)
  await first.stop()
  const second = await agents.start()

  assert.notEqual(second.env.NUPHOS_VAULT_KEY, first.env.NUPHOS_VAULT_KEY)
  assert.equal(await nuphosVaultToken(second.env), 'sk-ant-oat01-second')
  // Signed back in as the first account: neither earlier key reads anything.
  userId = 'u1'
  assert.equal(await nuphosVaultToken(second.env), null)
  await second.stop()
  assert.equal(await nuphosVaultToken(first.env), null)
  const again = await agents.start()

  assert.equal(await nuphosVaultToken(again.env), 'sk-ant-oat01-first')
  // A read under way when the account signs out sends nothing.
  let release = () => {}

  agents.holding(
    new Promise((resolve) => {
      release = resolve
    }),
  )
  const pending = nuphosVaultToken(again.env)

  await new Promise((resolve) => setTimeout(resolve, 20))
  userId = null
  release()
  assert.equal(await pending, null)
})

test("an agent's key closes when it stops, exits or fails to start, and only its own", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-exit-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeVaultRef(path.join(root, 'users', 'u1'), { owner: 'alice', item: 'claude' })
  const agents = agentsOf(root, () => 'u1')
  const first = await agents.start()
  const second = await agents.start()

  assert.notEqual(second.env.NUPHOS_VAULT_KEY, first.env.NUPHOS_VAULT_KEY)
  assert.notEqual(second.env.NUPHOS_VAULT_SOCKET, first.env.NUPHOS_VAULT_SOCKET)
  assert.equal(await nuphosVaultToken(first.env), 'sk-ant-oat01-claude')
  // It exits on its own: its key reads nothing, the other agent's still does.
  first.exit()
  assert.equal(await nuphosVaultToken(first.env), null)
  assert.equal(await nuphosVaultToken(second.env), 'sk-ant-oat01-claude')
  await second.stop()
  assert.equal(await nuphosVaultToken(second.env), null)
  // A start that fails closes the socket it was handed.
  agents.failing(true)
  const failed = await agents.start()

  assert.equal(typeof failed.env.NUPHOS_VAULT_SOCKET, 'string')
  assert.equal(await nuphosVaultToken(failed.env), null)
})

test('a Box starts Antigravity with its token file, so resetting the Box signs it out', async () => {
  const computer = { apiUrl: 'http://127.0.0.1:1', userId: 'u', deviceId: 'd', credential: 'c' }

  assert.equal(
    (await agentHostDeps({ ...computer, box: true }).userEnv()).AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
    '1',
  )
  // A person's computer keeps the sign-in its own CLI chose.
  assert.equal(
    (await agentHostDeps(computer).userEnv()).AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
    process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
  )
  assert.equal((await agentHostDeps(null).userEnv()).HOME, process.env.HOME)
})
