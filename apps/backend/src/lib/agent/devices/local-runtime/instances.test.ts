import { expect, spyOn, test } from 'bun:test'

import { setLocalMemoryProtection } from '@/lib/claude-code-preview/computer-app-update'

import { createLocalTunnelBus } from './bus'
import { setLocalCustomAgent } from './custom-agent'
import { attachRuntimeTunnel } from './holder'
import {
  checkLocalCustomProvider,
  readLocalCustomProvider,
  setLocalCustomProvider,
} from './custom-provider'
import {
  commitLocalAgentInstance,
  createLocalAgentInstance,
  listLocalVaultItems,
  openLocalDesktop,
  readLocalVaultItem,
  removeLocalAgentInstance,
  resetLocalAgentInstance,
  setLocalAutoInstall,
} from './instances'
import { createMemoryPresenceStore } from './presence'
import { holderChannel, localRuntimeStatusSchema, streamChannel } from './protocol'
import { DeviceRuntimeSocket } from './socket'

import type { HolderMessage } from './protocol'
import type { DeviceRuntimeSocketDeps } from './socket'

const instance = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  provider: 'claude-code' as const,
  label: 'Work',
}
const target = { userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }

function setup(capable = true) {
  const bus = createLocalTunnelBus()
  const presence = {
    get: async () => ({
      conn: 'c1',
      seenAt: Date.now(),
      status: { agents: {}, agentInstances: capable },
    }),
  }

  return { bus, deps: { bus, presence } as unknown as DeviceRuntimeSocketDeps }
}

test('create RPC confirms the exact instance over the existing device tunnel', async () => {
  const { bus, deps } = setup()
  let stream = ''

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const frame = JSON.parse(raw) as HolderMessage

    if (frame.t === 'open') {
      expect(frame.purpose).toBe('instances')
      stream = frame.s
      void bus.publish(streamChannel(stream), JSON.stringify({ t: 'opened' }))
    } else if (frame.t === 'data') {
      const request = JSON.parse(frame.d)

      expect(request.method).toBe('create')
      expect(request).toEqual({ method: 'create', ...instance })
      void bus.publish(
        streamChannel(stream),
        JSON.stringify({ t: 'data', d: JSON.stringify({ ok: true, instance }) }),
      )
    }
  })
  expect(await createLocalAgentInstance(target, instance, { deps })).toEqual(instance)
})

test('legacy hosts refuse create without opening a provider default', async () => {
  const { bus, deps } = setup(false)
  let opens = 0

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    if (JSON.parse(raw).t === 'open') opens++
  })
  await expect(createLocalAgentInstance(target, instance, { deps })).rejects.toMatchObject({
    code: 'runtime_offline',
  })
  expect(opens).toBe(0)
})

test('unanswered creates time out and close their stream', async () => {
  const { deps } = setup()

  await expect(
    createLocalAgentInstance(target, instance, { deps, timeoutMs: 5 }),
  ).rejects.toMatchObject({ code: 'agent_instance_timeout' })
})

test('the holder forwards the selected instance id and never opens an unknown one', async () => {
  const bus = createLocalTunnelBus()
  const presence = createMemoryPresenceStore()
  const opened: unknown[] = []
  const tunnel = await attachRuntimeTunnel(
    'owner',
    'box',
    {
      send(frame) {
        if (frame.t === 'open') opened.push(frame)
      },
      close() {},
    },
    { bus, presence, isMember: async () => true, heartbeatMs: 60_000 },
  )

  tunnel.receive(
    JSON.stringify({
      t: 'status',
      status: {
        agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } },
        instances: [{ ...instance, cli: { installed: true, loggedIn: false } }],
      },
    }),
  )
  tunnel.receive(JSON.stringify({ t: 'pong' }))
  await new Promise((resolve) => setTimeout(resolve, 5))
  const exact = new DeviceRuntimeSocket(
    { ...target, purpose: 'control', provider: instance.provider, instanceId: instance.instanceId },
    { bus, presence },
  )
  const missing = new DeviceRuntimeSocket(
    {
      ...target,
      purpose: 'control',
      provider: instance.provider,
      instanceId: '22222222-2222-4222-8222-222222222222',
    },
    { bus, presence },
  )

  try {
    await exact.connect()
    await missing.connect()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({
      t: 'open',
      instanceId: instance.instanceId,
      provider: instance.provider,
      purpose: 'control',
      teamId: target.teamId,
    })
    expect(missing.readyState).toBe(3)
  } finally {
    exact.close()
    missing.close()
    tunnel.closed()
  }
})

/** A host that answers every request with `reply`, recording what it was asked. */
async function answering(reply: (request: Record<string, unknown>) => object) {
  const { bus, deps } = setup()
  const requests: Record<string, unknown>[] = []
  let stream = ''

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const frame = JSON.parse(raw) as HolderMessage

    if (frame.t === 'open') {
      stream = frame.s
      void bus.publish(streamChannel(stream), JSON.stringify({ t: 'opened' }))
    } else if (frame.t === 'data') {
      const request = JSON.parse(frame.d) as Record<string, unknown>

      requests.push(request)
      void bus.publish(
        streamChannel(stream),
        JSON.stringify({ t: 'data', d: JSON.stringify(reply(request)) }),
      )
    }
  })

  return { deps, requests }
}

test('create returns the pending agent the host recorded', async () => {
  const { deps } = await answering(() => ({
    ok: true,
    instance: { ...instance, state: 'pending' },
  }))

  expect(await createLocalAgentInstance(target, instance, { deps })).toEqual({
    ...instance,
    state: 'pending',
  })
})

test('commit and remove name only the instance, and surface the host refusal', async () => {
  const { deps, requests } = await answering((request) =>
    request.method === 'commit'
      ? { ok: false, error: 'The agent is not signed in yet' }
      : { ok: true },
  )

  await removeLocalAgentInstance(target, { instanceId: instance.instanceId }, { deps })
  await expect(
    commitLocalAgentInstance(target, { instanceId: instance.instanceId }, { deps }),
  ).rejects.toMatchObject({
    code: 'agent_instance_failed',
    message: 'The agent is not signed in yet',
  })
  expect(requests).toEqual([
    { method: 'remove', instanceId: instance.instanceId },
    { method: 'commit', instanceId: instance.instanceId },
  ])
})

test('a commit for the computer’s own agent names only its provider', async () => {
  const { deps, requests } = await answering(() => ({ ok: true }))

  await commitLocalAgentInstance(target, { provider: 'codex' }, { deps })
  expect(requests).toEqual([{ method: 'commit', provider: 'codex' }])
})

test('a commit gives the computer as long as a removal to check the sign-in', async () => {
  const { deps } = await answering(() => ({ ok: true }))
  const timers = spyOn(globalThis, 'setTimeout')

  try {
    // The computer probes the CLI and may start the agent before it answers.
    await commitLocalAgentInstance(target, { provider: 'antigravity' }, { deps })
    expect(timers.mock.calls.map(([, ms]) => ms)).toContain(45_000)
  } finally {
    timers.mockRestore()
  }
})

test('a reply about a different agent is rejected', async () => {
  const { deps } = await answering(() => ({
    ok: true,
    instance: { ...instance, instanceId: '22222222-2222-4222-8222-222222222222' },
  }))

  await expect(
    commitLocalAgentInstance(target, { instanceId: instance.instanceId }, { deps }),
  ).rejects.toMatchObject({ code: 'agent_instance_invalid_response' })
})

test('reset names an added agent by its instance id and a default one by its provider', async () => {
  const { deps, requests } = await answering((request) =>
    request.instanceId ? { ok: true, instance } : { ok: true },
  )

  await resetLocalAgentInstance(target, { instanceId: instance.instanceId }, { deps })
  await resetLocalAgentInstance(target, { provider: 'codex' }, { deps })
  expect(requests).toEqual([
    { method: 'reset', instanceId: instance.instanceId },
    { method: 'reset', provider: 'codex' },
  ])
})

test('reset surfaces the host refusal and an unanswered reset times out', async () => {
  const { deps } = await answering(() => ({
    ok: false,
    error: 'Only a computer from Nuphos resets its default runtimes',
  }))

  await expect(
    resetLocalAgentInstance(target, { provider: 'claude-code' }, { deps }),
  ).rejects.toMatchObject({
    code: 'agent_instance_failed',
    message: 'Only a computer from Nuphos resets its default runtimes',
  })
  await expect(
    resetLocalAgentInstance(target, { provider: 'codex' }, { deps: setup().deps, timeoutMs: 5 }),
  ).rejects.toMatchObject({ code: 'agent_instance_timeout' })
})

test('a Custom ACP reaches the host whole, and a refusal logs nothing of it', async () => {
  const agent = {
    command: '/opt/secret-agent',
    args: ['--secret-arg'],
    env: { KEY: 'secret-value' },
  }
  let refuse = false
  const { deps, requests } = await answering(() =>
    refuse ? { ok: false, error: 'This computer can’t run that program.' } : { ok: true },
  )
  const logs = (['log', 'info', 'warn', 'error'] as const).map((level) => spyOn(console, level))

  try {
    await setLocalCustomAgent(target, agent, { deps })
    expect(requests).toEqual([{ method: 'setCustomAgent', teamId: target.teamId, agent }])
    refuse = true
    await expect(setLocalCustomAgent(target, agent, { deps })).rejects.toMatchObject({
      code: 'agent_instance_failed',
    })
    const logged = JSON.stringify(logs.map((log) => log.mock.calls))

    expect(logged).toContain('setCustomAgent')
    expect(logged).not.toContain('secret')
  } finally {
    for (const log of logs) log.mockRestore()
  }
})

test('a host that can reset agents says so in its status', () => {
  expect(localRuntimeStatusSchema.parse({ agents: {}, agentReset: true }).agentReset).toBe(true)
  expect(localRuntimeStatusSchema.parse({ agents: {} }).agentReset).toBeUndefined()
  expect(() => localRuntimeStatusSchema.parse({ agents: {}, agentReset: 'yes' })).toThrow()
})

// #2947: a Mac that cannot be controlled refuses its screen, and the viewer is told why.
test('opening a desktop surfaces the host refusal word for word and logs the reason', async () => {
  const reason =
    'Accessibility is not allowed for Nuphos yet. Allow it on this Mac in System Settings > Privacy & Security > Accessibility.'
  const { deps, requests } = await answering(() => ({ ok: false, error: reason }))
  const warn = spyOn(console, 'warn').mockImplementation(() => null)

  try {
    await expect(openLocalDesktop(target, 'runtime:mac', { deps })).rejects.toMatchObject({
      status: 409,
      code: 'agent_instance_failed',
      message: reason,
    })
    expect(requests).toEqual([{ method: 'desktop', sessionId: 'runtime:mac' }])
    const logged = warn.mock.calls
      .map((call) => JSON.parse(String(call[0])) as Record<string, unknown>)
      .find((line) => line.event === 'agent.local_runtime.instance_request_failed')

    expect(logged).toMatchObject({
      level: 'warn',
      event: 'agent.local_runtime.instance_request_failed',
      user_id: target.userId,
      actor_id: target.actorId,
      device_id: target.deviceId,
      team_id: target.teamId,
      method: 'desktop',
      error_code: 'agent_instance_failed',
      reason,
    })
  } finally {
    warn.mockRestore()
  }
})

// A Linux desktop pool runs its one shared desktop on :1000.
test('a computer’s desktop on :1000 is listed in its status and opens', async () => {
  const desktops = [{ display: 1000, sessionId: 'chat' }]
  const { deps } = await answering(() => ({ ok: true, display: 1000 }))

  expect(localRuntimeStatusSchema.parse({ agents: {}, desktops }).desktops).toEqual(desktops)
  expect(await openLocalDesktop(target, 'chat', { deps })).toBe(1000)
})

test('the card’s switch reaches the computer, and its answer comes back through the tunnel', async () => {
  const { deps, requests } = await answering((request) => ({
    ok: true,
    enabled: request.enabled,
    ...(typeof request.stopDocker === 'boolean' ? { stopDocker: request.stopDocker } : {}),
  }))

  expect(await setLocalAutoInstall(target, false, { deps })).toEqual({ enabled: false })
  expect(
    await setLocalMemoryProtection(target, { enabled: true, stopDocker: false }, { deps }),
  ).toEqual({ enabled: true, stopDocker: false })
  expect(requests).toEqual([
    { method: 'autoInstall', enabled: false },
    { method: 'memoryProtection', enabled: true, stopDocker: false },
  ])
})

test('a computer that answers without the switch is an invalid answer', async () => {
  const { deps } = await answering(() => ({ ok: true }))

  await expect(setLocalAutoInstall(target, true, { deps })).rejects.toMatchObject({
    code: 'agent_instance_invalid_response',
  })
  await expect(
    setLocalMemoryProtection(target, { enabled: true, stopDocker: false }, { deps }),
  ).rejects.toMatchObject({
    code: 'agent_instance_invalid_response',
  })
})

test('the computer lists what is shared with it and opens an item into a file, answering its path only', async () => {
  const shared = { vaults: ['alice'], items: [{ userId: 'alice', name: 'Alice', item: 'note' }] }
  const { deps, requests } = await answering((request) =>
    request.method === 'vaultList' ? { ok: true, shared } : { ok: true, path: '/vault/alice.note' },
  )

  expect(await listLocalVaultItems(target, { deps })).toEqual(shared)
  expect(await readLocalVaultItem(target, { owner: 'alice', item: 'note' }, { deps })).toBe(
    '/vault/alice.note',
  )
  expect(requests).toEqual([
    { method: 'vaultList' },
    { method: 'vaultGet', vault: { owner: 'alice', item: 'note' } },
  ])
})

test('an older computer refuses the Vault methods, and the agent reads its words', async () => {
  const { deps } = await answering(() => ({ ok: false, error: 'Unsupported instance method' }))

  await expect(listLocalVaultItems(target, { deps })).rejects.toMatchObject({
    message: 'Unsupported instance method',
  })
  const empty = await answering(() => ({ ok: true }))

  await expect(
    readLocalVaultItem(target, { owner: 'alice', item: 'note' }, { deps: empty.deps }),
  ).rejects.toMatchObject({ code: 'agent_instance_invalid_response' })
})

test('a custom provider is read, saved and tested on the computer, which never answers its key', async () => {
  const agent = { instanceId: instance.instanceId }
  const value = { baseUrl: 'https://gw.example.com/v1', models: ['glm-4.6'], apiKey: 'sk-fake' }
  const saved = { baseUrl: value.baseUrl, models: value.models, hasKey: true }
  const check = { host: 'gw.example.com', reached: true as const, ms: 12 }
  const { deps, requests } = await answering((request) => ({
    ok: true,
    ...(request.method === 'customProvider'
      ? // Dropped here even from a computer that sent it.
        { customProvider: { ...saved, apiKey: 'sk-fake' } }
      : {}),
    ...(request.method === 'checkCustomProvider' ? { check } : {}),
  }))

  expect(await readLocalCustomProvider(target, agent, { deps })).toEqual(saved)
  await setLocalCustomProvider(target, agent, value, { deps })
  await setLocalCustomProvider(target, { provider: 'codex' }, null, { deps })
  expect(await checkLocalCustomProvider(target, agent, value, { deps })).toEqual(check)
  expect(requests).toEqual([
    { method: 'customProvider', ...agent },
    { method: 'setCustomProvider', ...agent, teamId: target.teamId, value },
    { method: 'setCustomProvider', provider: 'codex', teamId: target.teamId, value: null },
    { method: 'checkCustomProvider', ...agent, teamId: target.teamId, value },
  ])

  const none = await answering(() => ({ ok: true, customProvider: null }))

  expect(await readLocalCustomProvider(target, agent, { deps: none.deps })).toBeNull()
})

test('the computer’s refusals an app tells apart keep their code; any other code does not pass', async () => {
  for (const [code, status, answered] of [
    ['custom_provider_invalid', 400, 'custom_provider_invalid'],
    ['agent_not_found', 404, 'agent_not_found'],
    ['custom_provider_key_required', 409, 'custom_provider_key_required'],
    ['custom_provider_not_saved', 409, 'custom_provider_not_saved'],
    ['something_else', 409, 'agent_instance_failed'],
  ] as const) {
    const { deps } = await answering(() => ({ ok: false, error: 'No.', code }))
    const warn = spyOn(console, 'warn').mockImplementation(() => null)

    try {
      await expect(
        setLocalCustomProvider(target, { provider: 'codex' }, null, { deps }),
      ).rejects.toMatchObject({ status, code: answered, message: 'No.' })
    } finally {
      warn.mockRestore()
    }
  }
})
