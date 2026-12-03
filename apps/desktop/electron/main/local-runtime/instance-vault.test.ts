import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { readInstances } from './agent-instances.ts'
import { InstanceControllers } from './instance-controllers.ts'

import type { AgentCliStatus } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'

// An agent's controller as far as signing in goes: each refresh probes its login with its deps.
function setup(t: { after: (fn: () => void) => void }, readsVault = true) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-instance-vault-'))
  const shared = new Map([['alice/claude', 'sk-ant-oat01-fictional']])

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const deps = {
    dataDir: () => root,
    userEnv: async () => ({}),
    probeCli: async () => ({ installed: true, loggedIn: false, path: '/mock' }) as AgentCliStatus,
    vault: readsVault
      ? {
          list: async () => ({
            vaults: ['alice'],
            items: [
              { userId: 'alice', name: 'Alice', item: 'claude' },
              { userId: 'alice', name: 'Alice', item: 'note' },
            ],
          }),
          read: async ({ owner, item }: { owner: string; item: string }) => {
            const value =
              owner === 'alice' && item === 'note' ? 'hello' : shared.get(`${owner}/${item}`)

            if (value === undefined) throw new Error('not shared')

            return value
          },
        }
      : undefined,
  } as unknown as LocalRuntimeControllerDeps
  const instances = new InstanceControllers(
    deps,
    (childDeps, provider) => {
      let cli: AgentCliStatus | undefined
      const refresh = async () => {
        cli = await childDeps.probeCli(provider, await childDeps.userEnv(), undefined)

        return {} as never
      }

      return {
        setUser: () => refresh().then(() => undefined),
        shutdown: async () => {},
        whileStopped: async (_provider, work) => work(),
        refresh,
        state: () => ({ workspace: root, agents: { [provider]: { cli } } }) as never,
        runtime: () => null,
        runtimeForStream: () => null,
        status: () => ({ agents: {} }),
      }
    },
    () => {},
  )

  return { instances, shared, inventory: () => readInstances(path.join(root, 'users', 'alice')) }
}

test('an added Claude Code agent signs in with a token chosen from what is shared', async (t) => {
  const { instances, shared, inventory } = setup(t)
  const instanceId = randomUUID()

  await instances.load('alice')
  await instances.request(
    { method: 'create', instanceId, provider: 'claude-code', label: 'Work' },
    'alice',
  )
  // Only Claude Code tokens are offered, and never their values.
  assert.deepEqual(await instances.request({ method: 'vaultTokens', instanceId }, 'alice'), {
    vault: {
      vaults: ['alice'],
      tokens: [{ owner: 'alice', ownerName: 'Alice', item: 'claude' }],
      current: null,
    },
  })
  await assert.rejects(
    instances.request(
      { method: 'useVaultToken', instanceId, vault: { owner: 'alice', item: 'note' } },
      'alice',
    ),
    /not shared/u,
  )
  const chosen = { owner: 'alice', item: 'claude' }

  assert.deepEqual(
    await instances.request({ method: 'useVaultToken', instanceId, vault: chosen }, 'alice'),
    { instance: { instanceId, provider: 'claude-code', label: 'Work', state: 'ready' } },
  )
  // Kept by reference only, so it outlives a restart and is read again then.
  assert.deepEqual(inventory(), [
    { instanceId, provider: 'claude-code', label: 'Work', state: 'ready', vault: chosen },
  ])
  assert.ok(!JSON.stringify(inventory()).includes('sk-ant'))
  assert.deepEqual(
    (
      (await instances.request({ method: 'vaultTokens', instanceId }, 'alice')) as {
        vault: { current: unknown }
      }
    ).vault.current,
    chosen,
  )
  // Unshared: still added, now not signed in.
  shared.clear()
  await instances.refresh(false)
  assert.equal(instances.status()[0]?.cli?.loggedIn, false)
  assert.equal(inventory().length, 1)
  // Signing in with its own login instead forgets the token.
  await instances.request({ method: 'useVaultToken', instanceId, vault: null }, 'alice')
  assert.equal(inventory()[0]?.vault, undefined)
  await instances.shutdown()
})

test('a host that cannot read the Vault has no token shared with it', async (t) => {
  const { instances } = setup(t, false)

  await instances.load('alice')
  assert.deepEqual(await instances.request({ method: 'vaultTokens' }, 'alice'), {
    vault: { vaults: [], tokens: [], current: null },
  })
  await instances.shutdown()
})

test('an agent lists what is shared and opens one item into a file only its user reads', async (t) => {
  const { instances } = setup(t)

  await instances.load('alice')
  // Every item, by owner and name, never a value.
  const listed = await instances.request({ method: 'vaultList' }, 'alice')

  assert.deepEqual(listed, {
    shared: {
      vaults: ['alice'],
      items: [
        { userId: 'alice', name: 'Alice', item: 'claude' },
        { userId: 'alice', name: 'Alice', item: 'note' },
      ],
    },
  })
  const { path: file } = (await instances.request(
    { method: 'vaultGet', vault: { owner: 'alice', item: 'note' } },
    'alice',
  )) as { path: string }

  t.after(() => rmSync(file, { force: true }))
  assert.equal(readFileSync(file, 'utf8'), 'hello')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  await assert.rejects(
    instances.request({ method: 'vaultGet', vault: { owner: 'alice', item: 'gone' } }, 'alice'),
    /not shared/u,
  )
  // A name that would leave the directory is refused before anything is read.
  await assert.rejects(
    instances.request({ method: 'vaultGet', vault: { owner: 'alice', item: '../x' } }, 'alice'),
    /Invalid Vault item/u,
  )
  await instances.shutdown()
})

test('a host that cannot read the Vault lists nothing and opens nothing', async (t) => {
  const { instances } = setup(t, false)

  await instances.load('alice')
  assert.deepEqual(await instances.request({ method: 'vaultList' }, 'alice'), {
    shared: { vaults: [], items: [] },
  })
  await assert.rejects(
    instances.request({ method: 'vaultGet', vault: { owner: 'alice', item: 'note' } }, 'alice'),
    /not in a vault/u,
  )
  await instances.shutdown()
})
