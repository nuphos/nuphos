import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { readInstances } from './agent-instances.ts'
import { InstanceControllers } from './instance-controllers.ts'
import { readVaultRef, VaultItemGone, withVaultToken } from './vault-token.ts'

import type { AgentCliStatus, LocalAgentProvider } from './agent-cli.ts'
import type { Agent, LocalRuntimeControllerDeps } from './controller-types.ts'
import type { OwnAgents } from './own-agents.ts'

// An agent's controller as far as signing in goes: each refresh probes its login with its deps,
// which it reads the Vault item it signs in with through, as LocalRuntimeController does.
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

            if (value === undefined) throw new VaultItemGone()

            return value
          },
        }
      : undefined,
  } as unknown as LocalRuntimeControllerDeps
  const own = withVaultToken(deps, () => 'alice')
  const agents = { 'claude-code': { cli: null } } as unknown as Record<string, Agent>
  const instances = new InstanceControllers(
    deps,
    (childDeps, provider) => {
      const agentDeps = withVaultToken(childDeps, () => 'alice')
      let cli: AgentCliStatus | undefined
      const refresh = async () => {
        cli = await agentDeps.probeCli(provider, await agentDeps.userEnv(), undefined)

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
    {
      // The computer's own Claude Code, read again as a sign-in from the vault asks.
      own: {
        signedIn: async (provider: LocalAgentProvider) => {
          const cli = await own.probeCli(provider, await own.userEnv(), undefined)

          agents[provider]!.cli = cli

          return cli.installed && cli.loggedIn === true
        },
      } as unknown as OwnAgents,
    },
  )
  const userDir = (...parts: string[]) => path.join(root, ...parts, 'users', 'alice')

  return {
    instances,
    shared,
    agents,
    userDir,
    inventory: () => readInstances(userDir()),
    ref: (instanceId?: string) =>
      readVaultRef(instanceId ? userDir('instances', instanceId) : userDir()),
  }
}

test('an added Claude Code agent signs in with a token chosen from what is shared', async (t) => {
  const { instances, shared, inventory, ref } = setup(t)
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
  // Kept by reference only, in the agent's own directory, so it outlives a restart and is read
  // again then.
  assert.deepEqual(inventory(), [
    { instanceId, provider: 'claude-code', label: 'Work', state: 'ready' },
  ])
  assert.deepEqual(ref(instanceId), chosen)
  assert.equal(ref(), undefined)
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
  assert.equal(ref(instanceId), undefined)
  await instances.shutdown()
})

test('the computer’s own Claude Code signs in with a token chosen from what is shared', async (t) => {
  const { instances, shared, agents, ref } = setup(t)

  await instances.load('alice')
  // Named by no instance id, as the computer's own agent is everywhere else.
  assert.deepEqual(await instances.request({ method: 'vaultTokens' }, 'alice'), {
    vault: {
      vaults: ['alice'],
      tokens: [{ owner: 'alice', ownerName: 'Alice', item: 'claude' }],
      current: null,
    },
  })
  const chosen = { owner: 'alice', item: 'claude' }

  assert.deepEqual(await instances.request({ method: 'useVaultToken', vault: chosen }, 'alice'), {})
  assert.deepEqual(ref(), chosen)
  assert.equal(agents['claude-code']?.cli?.installed && agents['claude-code'].cli.loggedIn, true)
  assert.deepEqual(
    (
      (await instances.request({ method: 'vaultTokens' }, 'alice')) as {
        vault: { current: unknown }
      }
    ).vault.current,
    chosen,
  )
  // Unshared: the token no longer signs it in.
  shared.clear()
  await assert.rejects(
    instances.request({ method: 'useVaultToken', vault: chosen }, 'alice'),
    /not shared/u,
  )
  await instances.request({ method: 'useVaultToken', vault: null }, 'alice')
  assert.equal(ref(), undefined)
  await instances.shutdown()
})

test('an added agent’s Vault item kept in its record moves to its own directory', async (t) => {
  const { instances, inventory, ref, userDir } = setup(t)
  const instanceId = randomUUID()
  const chosen = { owner: 'alice', item: 'claude' }
  const record = { instanceId, provider: 'claude-code', label: 'Work', state: 'ready' }

  mkdirSync(userDir(), { recursive: true })
  writeFileSync(
    path.join(userDir(), 'instances.json'),
    JSON.stringify([{ ...record, vault: chosen }]),
  )
  assert.deepEqual(inventory()[0]?.vault, chosen)
  await instances.load('alice')
  assert.deepEqual(ref(instanceId), chosen)
  assert.deepEqual(inventory(), [record])
  assert.equal(instances.status()[0]?.cli?.loggedIn, true)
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
