import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { readInstances, writeInstances } from './agent-instances.ts'
import { localProviders } from './custom-provider-local.ts'
import { readCustomProviders } from './custom-provider.ts'
import { InstanceControllers, PENDING_TTL_MS } from './instance-controllers.ts'

import type { AgentInstanceRecord } from './agent-instances.ts'
import type { LocalRuntimeController } from './controller.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'

type Fake = {
  loggedIn: boolean | null
  started: boolean
  stopped: boolean
  restarts: boolean[]
  release?: () => void
}

function setup(
  t: { after: (fn: () => void) => void },
  options: { slowStart?: boolean; credentialStays?: boolean; writesAfterStop?: boolean } = {},
) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-instance-lifecycle-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fakes = new Map<string, Fake>()
  const removedCredentials: string[] = []
  const deletedKeys: string[] = []
  let now = Date.parse('2026-10-15T00:00:00Z')
  const deps = {
    dataDir: () => root,
    userEnv: async () => ({}),
    providerKeys: {
      delete: async (account: string) => {
        deletedKeys.push(account)
      },
    },
  } as unknown as LocalRuntimeControllerDeps
  const instances = new InstanceControllers(
    deps,
    (childDeps, provider) => {
      const fake: Fake = { loggedIn: false, started: false, stopped: false, restarts: [] }

      fakes.set(childDeps.dataDir(), fake)

      return {
        setUser: () =>
          options.slowStart
            ? new Promise<void>((resolve) => {
                fake.release = () => {
                  fake.started = true
                  resolve()
                }
              })
            : Promise.resolve().then(() => {
                fake.started = true
              }),
        shutdown: async () => {
          fake.stopped = true
          if (options.writesAfterStop) await writeAfterStop(childDeps.dataDir())
        },
        whileStopped: async (_provider, work) => work(),
        refresh: async (restart: boolean) => {
          fake.restarts.push(restart)

          return {} as never
        },
        state: () =>
          ({
            // As runtimeStateOf derives it, under the instance's own data dir.
            workspace: path.join(childDeps.dataDir(), 'users', 'alice', 'workspace'),
            agents: {
              [provider]: {
                cli: { installed: true, loggedIn: fake.loggedIn, path: '/mock' },
              },
            },
          }) as never,
        runtime: () => null,
        runtimeForStream: () => null,
        status: () => ({ agents: {} }),
      }
    },
    () => {},
    {
      now: () => now,
      removeCredential: async (env) => {
        if (options.credentialStays) throw new Error('The Keychain entry could not be deleted')
        removedCredentials.push(env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? '')
      },
    },
  )
  const dirOf = (id: string) => path.join(root, 'instances', id)
  const fakeOf = (id: string) => fakes.get(dirOf(id))!
  const inventory = () => readInstances(path.join(root, 'users', 'alice'))

  return {
    root,
    instances,
    dirOf,
    fakeOf,
    inventory,
    removedCredentials,
    deletedKeys,
    advance: (ms: number) => {
      now += ms
    },
  }
}

/**
 * Without a systemd scope, openab exits before the agents it reaps do, and an agent still
 * writes its session files under the instance directory while that is being removed.
 */
async function writeAfterStop(dir: string): Promise<void> {
  const sessions = path.join(dir, 'sessions')

  mkdirSync(sessions, { recursive: true })
  const writer = spawn(
    process.execPath,
    [
      '-e',
      `const fs = require('node:fs')
      const end = Date.now() + 300
      fs.writeFileSync(process.argv[1] + '/0', 'x')
      process.stdout.write('ready')
      for (let i = 1; Date.now() < end; i++)
        try { fs.writeFileSync(process.argv[1] + '/' + i, 'x') } catch {}`,
      sessions,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )

  await once(writer.stdout, 'data')
}

const claude = () => ({
  instanceId: randomUUID(),
  provider: 'claude-code' as const,
  label: 'Claude',
})

test('create answers before the agent starts, and a pending agent is reported as pending', async (t) => {
  const { instances, fakeOf, inventory } = setup(t, { slowStart: true })

  await instances.load('alice')
  const agent = claude()
  const reply = (await instances.request({ method: 'create', ...agent }, 'alice')) as {
    instance: { state: string }
  }

  assert.equal(reply.instance.state, 'pending')
  assert.equal(fakeOf(agent.instanceId).started, false)
  assert.equal(instances.status()[0]?.state, 'pending')
  assert.equal(inventory()[0]?.state, 'pending')
  fakeOf(agent.instanceId).release!()
})

test('commit keeps a signed-in agent and refuses one that is not signed in', async (t) => {
  const { instances, fakeOf, inventory } = setup(t)

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  await assert.rejects(
    instances.request({ method: 'commit', instanceId: agent.instanceId }, 'alice'),
    /not signed in/u,
  )
  fakeOf(agent.instanceId).loggedIn = true
  await instances.request({ method: 'commit', instanceId: agent.instanceId }, 'alice')
  assert.deepEqual(inventory(), [{ ...agent, state: 'ready' }])
  assert.equal(instances.status()[0]?.state, 'ready')
})

test('a refresh that finds the agent signed in commits it without a request', async (t) => {
  const { instances, fakeOf, inventory } = setup(t)

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  fakeOf(agent.instanceId).loggedIn = true
  await instances.refresh(false)
  assert.equal(inventory()[0]?.state, 'ready')
})

test('remove stops the agent and deletes its directory, Keychain entry and record', async (t) => {
  const { instances, fakeOf, dirOf, inventory, removedCredentials } = setup(t)

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  mkdirSync(path.join(dirOf(agent.instanceId), 'users', 'alice'), { recursive: true })
  writeFileSync(path.join(dirOf(agent.instanceId), 'users', 'alice', 'secret'), 'x')
  await instances.request({ method: 'remove', instanceId: agent.instanceId }, 'alice')
  assert.equal(fakeOf(agent.instanceId).stopped, true)
  assert.equal(existsSync(dirOf(agent.instanceId)), false)
  assert.deepEqual(inventory(), [])
  assert.deepEqual(removedCredentials, [
    path.join(dirOf(agent.instanceId), 'users', 'alice', 'claude-home'),
  ])
  assert.equal(instances.status().length, 0)
  // Idempotent: a retried removal of a gone agent succeeds.
  assert.deepEqual(
    await instances.request({ method: 'remove', instanceId: agent.instanceId }, 'alice'),
    {},
  )
  await assert.rejects(
    instances.request({ method: 'remove', instanceId: '../escape' }, 'alice'),
    /Invalid/u,
  )
})

test('remove deletes the directory an agent still writes to as it stops', async (t) => {
  const { instances, dirOf } = setup(t, { writesAfterStop: true })

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  await instances.request({ method: 'remove', instanceId: agent.instanceId }, 'alice')
  assert.equal(existsSync(dirOf(agent.instanceId)), false)
})

test('removing an added agent deletes its own custom provider key with its directory', async (t) => {
  const { instances, dirOf, deletedKeys } = setup(t)

  await instances.load('alice')
  for (const provider of ['opencode', 'codex', 'claude-code'] as const) {
    const agent = { instanceId: randomUUID(), provider, label: provider }

    await instances.request({ method: 'create', ...agent }, 'alice')
    mkdirSync(path.join(dirOf(agent.instanceId), 'users', 'alice'), { recursive: true })
    await instances.request({ method: 'remove', instanceId: agent.instanceId }, 'alice')
    assert.equal(deletedKeys.at(-1), `alice:${provider}:${agent.instanceId}`)
    assert.equal(existsSync(dirOf(agent.instanceId)), false)
  }
  assert.equal(deletedKeys.length, 3)
})

test('a provider saved on a pending OpenCode keeps it; removed, it succeeds signed out', async (t) => {
  const { root, instances, fakeOf, dirOf, inventory } = setup(t)

  await instances.load('alice')
  const agent = { instanceId: randomUUID(), provider: 'opencode' as const, label: 'OpenCode' }
  const providers = localProviders(
    () => root,
    { get: async () => null, set: async () => {}, delete: async () => {} },
    () =>
      ({
        state: () => ({ userId: 'alice', instances: instances.status() }),
        instanceRequest: (request: unknown) => instances.request(request, 'alice'),
      }) as unknown as LocalRuntimeController,
  )
  const local = { baseUrl: 'http://127.0.0.1:4000/v1', models: ['llama3'] }
  const saved = () => readCustomProviders(path.join(dirOf(agent.instanceId), 'users', 'alice'))

  await instances.request({ method: 'create', ...agent }, 'alice')
  // Not signed in yet: the save fails, so the dialog removes the runtime.
  await assert.rejects(providers.set('opencode', local, agent.instanceId), /not signed in/u)
  // withProviderStatus reports a saved provider as the sign-in.
  fakeOf(agent.instanceId).loggedIn = true
  await providers.set('opencode', local, agent.instanceId)
  assert.equal(inventory()[0]?.state, 'ready')
  assert.deepEqual(saved().opencode, local)

  fakeOf(agent.instanceId).loggedIn = false
  await providers.set('opencode', null, agent.instanceId)
  assert.equal(saved().opencode, undefined)
  assert.deepEqual(fakeOf(agent.instanceId).restarts, [true, true, true])
  assert.equal(inventory()[0]?.state, 'ready')
})

test('remove says so when the Keychain entry could not be deleted, and still deletes the directory', async (t) => {
  const { instances, dirOf } = setup(t, { credentialStays: true })

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  mkdirSync(path.join(dirOf(agent.instanceId), 'users', 'alice'), { recursive: true })
  await assert.rejects(
    instances.request({ method: 'remove', instanceId: agent.instanceId }, 'alice'),
    /Keychain/u,
  )
  assert.equal(existsSync(dirOf(agent.instanceId)), false)
})

test('a pending sign-in left past its expiry is removed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { instances, inventory, advance } = setup(t)

  await instances.load('alice')
  await instances.request({ method: 'create', ...claude() }, 'alice')
  advance(PENDING_TTL_MS)
  t.mock.timers.tick(PENDING_TTL_MS)
  // The expiry probes, then removes; let those promises run.
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(inventory(), [])
})

test('host start removes unfinished and signed-out legacy agents and keeps signed-in ones', async (t) => {
  const { root, instances, fakeOf, inventory } = setup(t)
  const pending = { ...claude(), state: 'pending' as const, createdAt: new Date().toISOString() }
  const legacyOut = claude()
  const legacyIn = claude()
  const legacyUnknown = claude()
  const ready = { ...claude(), state: 'ready' as const }
  const records: AgentInstanceRecord[] = [pending, legacyOut, legacyIn, legacyUnknown, ready]

  writeInstances(path.join(root, 'users', 'alice'), records)
  // Probe results are fixed per agent before load settles them.
  const load = instances.load('alice')

  fakeOf(legacyIn.instanceId).loggedIn = true
  fakeOf(legacyUnknown.instanceId).loggedIn = null
  fakeOf(ready.instanceId).loggedIn = false
  await load
  assert.deepEqual(
    inventory().map(({ instanceId, state }) => [instanceId, state]),
    [
      [legacyIn.instanceId, 'ready'],
      [legacyUnknown.instanceId, undefined],
      // A signed-in agent whose login expired stays: it signs in again.
      [ready.instanceId, 'ready'],
    ],
  )
})

test('host start still removes an unfinished agent whose Keychain entry could not be deleted', async (t) => {
  const { root, instances, inventory } = setup(t, { credentialStays: true })
  const pending = { ...claude(), state: 'pending' as const, createdAt: new Date().toISOString() }

  writeInstances(path.join(root, 'users', 'alice'), [pending])
  await instances.load('alice')
  assert.deepEqual(inventory(), [])
})

test('a sign-in restarts only agents of its provider, so other turns keep running', async (t) => {
  const { instances, fakeOf } = setup(t)

  await instances.load('alice')
  const claudeAgent = claude()
  const codexAgent = { instanceId: randomUUID(), provider: 'codex' as const, label: 'Codex' }

  await instances.request({ method: 'create', ...claudeAgent }, 'alice')
  await instances.request({ method: 'create', ...codexAgent }, 'alice')
  fakeOf(claudeAgent.instanceId).restarts.length = 0
  fakeOf(codexAgent.instanceId).restarts.length = 0
  await instances.refresh(true, ['claude-code'])
  assert.deepEqual(fakeOf(claudeAgent.instanceId).restarts, [true])
  assert.deepEqual(fakeOf(codexAgent.instanceId).restarts, [false])
  // A bundle update names no provider and restarts every agent.
  await instances.refresh(true)
  assert.deepEqual(fakeOf(codexAgent.instanceId).restarts, [false, true])
})

test("an instance's state carries its own workspace, never the default agent's", async (t) => {
  const { instances, dirOf } = setup(t)

  await instances.load('alice')
  const agent = claude()

  await instances.request({ method: 'create', ...agent }, 'alice')
  assert.equal(
    instances.states(false)[0]?.workspace,
    path.join(dirOf(agent.instanceId), 'users', 'alice', 'workspace'),
  )
})

test('AGY cannot create an instance that would reuse the OS keyring identity', async (t) => {
  const { instances, inventory } = setup(t)

  await instances.load('alice')
  await assert.rejects(
    instances.request(
      {
        method: 'create',
        instanceId: randomUUID(),
        provider: 'antigravity',
        label: 'Second account',
      },
      'alice',
    ),
    /shared OS sign-in/,
  )
  assert.deepEqual(inventory(), [])
  await instances.shutdown()
})
