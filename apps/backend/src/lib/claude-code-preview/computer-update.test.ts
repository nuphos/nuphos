import { describe, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'

import { computerUpdateStatus, hostAgents, requestComputerUpdate } from './computer-update'

import type { ComputerUpdateDeps } from './computer-update'
import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/computer-update.test.ts

const claude = localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'claude-code' })
const agents = {
  'claude-code': { version: 'claude-code 2.1.0' },
  codex: { version: 'codex 0.8.0' },
  // Grok updates itself, so no Update names it alone.
  grok: { version: 'grok 1.0.0' },
  opencode: {},
}
// A host of today: it reports its Nuphos, a staged release and that it updates its CLIs.
const today = {
  cliVersion: '0.40.0',
  agents,
  app: { version: '0.40.0', update: { version: '0.41.0', ready: true } },
  agentUpdate: {},
} as unknown as LocalRuntimeStatus

function deps(overrides: Partial<ComputerUpdateDeps> = {}) {
  const calls = { updated: [] as unknown[], agents: [] as unknown[], woken: [] as unknown[] }
  const value: ComputerUpdateDeps = {
    // Whoever manages pc-1; its host reports under its owner, u1.
    manage: async (actorId, _teamId, deviceId) => {
      if (actorId !== 'manager' || deviceId !== 'pc-1') throw new Error('not found')

      return { userId: 'u1' }
    },
    status: async () => today,
    wake: async (ref) => {
      calls.woken.push(ref)

      return false
    },
    latestAgentVersions: async () => ({ 'claude-code': '2.2.0', codex: '0.9.0' }),
    update: async (to) => {
      calls.updated.push(to)
    },
    updateAgent: async (to, provider) => {
      calls.agents.push({ ...to, provider })
    },
    ...overrides,
  }

  return { value, calls }
}

const pc1 = { deviceId: 'pc-1' }
const reporting = (status: Partial<LocalRuntimeStatus>) =>
  deps({ status: async () => ({ agents, ...status }) as LocalRuntimeStatus })

describe('computer software', () => {
  test('any computer shows what its host reports: Nuphos, the release it staged, each CLI', async () => {
    expect(await computerUpdateStatus(claude, deps().value)).toEqual({
      state: 'available',
      currentVersion: '0.40.0',
      latestVersion: '0.41.0',
      releaseUrl: expect.any(String),
      agents: [
        { provider: 'claude-code', currentVersion: '2.1.0', latestVersion: '2.2.0' },
        { provider: 'codex', currentVersion: '0.8.0', latestVersion: '0.9.0' },
        { provider: 'grok', currentVersion: '1.0.0', latestVersion: undefined },
      ],
      targets: ['runtime', 'claude-code', 'codex'],
    })
  })

  test('nothing staged is current; a release still downloading is not offered yet', async () => {
    for (const app of [
      { version: '0.40.0' },
      { version: '0.40.0', update: { version: '0.41.0', ready: false } },
    ]) {
      const status = await computerUpdateStatus(claude, reporting({ app, agentUpdate: {} }).value)

      expect(status).toMatchObject({ state: 'current', latestVersion: '0.40.0' })
      expect(status?.targets).toEqual(['claude-code', 'codex'])
    }
  })

  test('a host from before reports neither: its versions show, and Update offers nothing', async () => {
    const status = await computerUpdateStatus(claude, reporting({ cliVersion: '0.30.0' }).value)

    expect(status).toMatchObject({ state: 'unknown', currentVersion: '0.30.0', targets: [] })
  })

  test('the CLIs show while one updates, and why the last one failed', async () => {
    const updating = await computerUpdateStatus(
      claude,
      reporting({
        agentUpdate: { updating: 'codex', error: { provider: 'claude-code', message: 'EACCES' } },
      }).value,
    )

    expect(updating?.agents.slice(0, 2)).toEqual([
      { provider: 'claude-code', currentVersion: '2.1.0', latestVersion: '2.2.0', error: 'EACCES' },
      { provider: 'codex', currentVersion: '0.8.0', latestVersion: '0.9.0', updating: true },
    ])
  })

  test('providers reported only as added instances appear once with a valid version and update target', async () => {
    const work = '11111111-1111-4111-8111-111111111111'
    const personal = '22222222-2222-4222-8222-222222222222'
    const extra = '33333333-3333-4333-8333-333333333333'
    const teamCodex = '44444444-4444-4444-8444-444444444444'
    const extraGrok = '55555555-5555-4555-8555-555555555555'
    const addedOnly = {
      cliVersion: '0.40.0',
      app: { version: '0.40.0', update: { version: '0.41.0', ready: true } },
      agentUpdate: { updating: 'codex', error: { provider: 'claude-code', message: 'EACCES' } },
      agents: {
        antigravity: { cli: { installed: true, loggedIn: true }, version: 'antigravity 1.0.0' },
        codex: { cli: { installed: true, loggedIn: false } },
      },
      instances: [
        {
          instanceId: work,
          provider: 'claude-code',
          label: 'Work',
          state: 'ready',
          cli: { installed: true, loggedIn: true },
        },
        {
          instanceId: personal,
          provider: 'claude-code',
          label: 'Personal',
          state: 'ready',
          cli: { installed: true, loggedIn: true },
          version: 'claude-code 2.1.0',
        },
        {
          instanceId: extra,
          provider: 'claude-code',
          label: 'Extra',
          state: 'ready',
          cli: { installed: true, loggedIn: true },
          version: 'claude-code 2.1.0',
        },
        {
          instanceId: teamCodex,
          provider: 'codex',
          label: 'Team',
          state: 'ready',
          cli: { installed: true, loggedIn: true },
          version: 'codex 0.8.0',
        },
        {
          instanceId: extraGrok,
          provider: 'grok',
          label: 'Grok 2',
          state: 'ready',
          cli: { installed: true, loggedIn: true },
          version: 'grok 1.0.0',
        },
      ],
    } as unknown as LocalRuntimeStatus
    const claudeInstance = localRuntimeId({
      userId: 'u1',
      deviceId: 'pc-1',
      provider: 'claude-code',
      instanceId: personal,
    })

    expect(
      await computerUpdateStatus(
        claudeInstance,
        deps({ status: () => Promise.resolve(addedOnly) }).value,
      ),
    ).toEqual({
      state: 'available',
      currentVersion: '0.40.0',
      latestVersion: '0.41.0',
      releaseUrl: expect.any(String),
      agents: [
        { provider: 'antigravity', currentVersion: '1.0.0', latestVersion: undefined },
        {
          provider: 'claude-code',
          currentVersion: '2.1.0',
          latestVersion: '2.2.0',
          error: 'EACCES',
        },
        {
          provider: 'codex',
          currentVersion: '0.8.0',
          latestVersion: '0.9.0',
          updating: true,
        },
        { provider: 'grok', currentVersion: '1.0.0', latestVersion: undefined },
      ],
      targets: ['runtime', 'claude-code', 'codex'],
    })
    expect(hostAgents({ userId: 'u1', deviceId: 'pc-1' }, addedOnly)).toEqual([
      localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'antigravity' }),
      localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'codex' }),
      localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'claude-code', instanceId: work }),
      claudeInstance,
      localRuntimeId({
        userId: 'u1',
        deviceId: 'pc-1',
        provider: 'claude-code',
        instanceId: extra,
      }),
      localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'codex', instanceId: teamCodex }),
      localRuntimeId({ userId: 'u1', deviceId: 'pc-1', provider: 'grok', instanceId: extraGrok }),
    ])
  })

  test('outdated CLIs rejected by MIN_VERSIONS remain listed and updatable for both new and 0.41.2 hosts', async () => {
    const teamClaude = '66666666-6666-4666-8666-666666666666'
    const teamCodex = '77777777-7777-4777-8777-777777777777'
    const probeError =
      'Claude Code 2.1.310 is too old to run here. Update Claude Code to 2.1.326 or newer, then try again.'
    const dshError =
      "DeepSeek Harness couldn't start on this computer. It needs Node.js 24.9 or newer, and this computer has v22.0.0. Update Node.js, then try again."
    const latest = () => Promise.resolve({ 'claude-code': '2.1.352', codex: '0.179.0' })

    // Updated host: reports `version` alongside `probeError` on added instances.
    const withVersion = {
      cliVersion: '0.41.3',
      agentUpdate: {},
      agents: {
        antigravity: { cli: { installed: true, loggedIn: true }, version: 'antigravity 1.6.0' },
        dsh: { cli: { installed: false, loggedIn: false, probeError: dshError } },
      },
      instances: [
        {
          instanceId: teamClaude,
          provider: 'claude-code',
          label: 'Team Claude',
          state: 'ready',
          version: 'claude-code 2.1.310',
          cli: { installed: false, loggedIn: false, probeError },
        },
        {
          instanceId: teamCodex,
          provider: 'codex',
          label: 'Team Codex',
          state: 'ready',
          version: 'codex 0.177.4',
          cli: { installed: true, loggedIn: true },
        },
      ],
    } as unknown as LocalRuntimeStatus

    // Existing CLI 0.41.2 / Desktop 0.175.0 host: omitted `version` when MIN_VERSIONS rejected it.
    const legacyHost = {
      ...withVersion,
      cliVersion: '0.41.2',
      instances: [
        {
          instanceId: teamClaude,
          provider: 'claude-code',
          label: 'Team Claude',
          state: 'ready',
          cli: { installed: false, loggedIn: false, probeError },
        },
        withVersion.instances![1],
      ],
    } as unknown as LocalRuntimeStatus

    for (const reported of [withVersion, legacyHost]) {
      const result = await computerUpdateStatus(
        claude,
        deps({ status: () => Promise.resolve(reported), latestAgentVersions: latest }).value,
      )

      expect(result?.agents).toEqual([
        { provider: 'antigravity', currentVersion: '1.6.0', latestVersion: undefined },
        { provider: 'claude-code', currentVersion: '2.1.310', latestVersion: '2.1.352' },
        { provider: 'codex', currentVersion: '0.177.4', latestVersion: '0.179.0' },
      ])
      expect(result?.targets).toEqual(['claude-code', 'codex'])
    }
  })

  test('a computer that is away shows nothing, and an id that names none is not read', async () => {
    expect(
      await computerUpdateStatus(claude, deps({ status: async () => undefined }).value),
    ).toBeUndefined()
    const { value } = deps({
      status: async () => {
        throw new Error('read')
      },
    })

    expect(await computerUpdateStatus('managed_1', value)).toBeUndefined()
  })
})

describe('updating a computer', () => {
  test('Update restarts the host into the release it staged, as the person who asked', async () => {
    const { value, calls } = deps()

    expect(await requestComputerUpdate('t1', 'manager', pc1, 'runtime', value)).toEqual({
      version: '0.41.0',
    })
    // `all`, which clients before `target` send, is the same.
    expect(await requestComputerUpdate('t1', 'manager', pc1, 'all', value)).toEqual({
      version: '0.41.0',
    })
    const to = { userId: 'u1', deviceId: 'pc-1', actorId: 'manager', teamId: 't1' }

    expect(calls.updated).toEqual([to, to])
    expect(calls.agents).toEqual([])
  })

  test('one CLI is updated by the host itself, which restarts only that agent', async () => {
    const { value, calls } = deps()

    expect(await requestComputerUpdate('t1', 'manager', pc1, 'codex', value)).toEqual({
      target: 'codex',
    })
    expect(calls.agents).toEqual([
      { userId: 'u1', deviceId: 'pc-1', actorId: 'manager', teamId: 't1', provider: 'codex' },
    ])
    expect(calls.updated).toEqual([])
  })

  test('only whoever manages the computer may', async () => {
    const { value, calls } = deps()

    await expect(requestComputerUpdate('t1', 'stranger', pc1, 'runtime', value)).rejects.toThrow()
    await expect(requestComputerUpdate('t1', 'stranger', pc1, 'codex', value)).rejects.toThrow()
    // A runtime id names the computer's owner too; one that names another is not this computer.
    await expect(
      requestComputerUpdate('t1', 'manager', { ...pc1, userId: 'u2' }, 'runtime', value),
    ).rejects.toMatchObject({ status: 404, code: 'device_not_found' })
    expect([...calls.updated, ...calls.agents]).toEqual([])
    await requestComputerUpdate('t1', 'manager', { ...pc1, userId: 'u1' }, 'runtime', value)
    expect(calls.updated).toHaveLength(1)
  })

  test('a host from before is told to update on that computer, by what it reports', async () => {
    const old = reporting({ cliVersion: '0.30.0' })

    // Said as what updates it there: the CLI, or Nuphos Desktop.
    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'runtime', old.value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'app_update_unsupported',
      message: expect.stringContaining('Run “nuphos update” in a terminal on it'),
    })
    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'runtime', reporting({}).value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'app_update_unsupported',
      message: expect.stringContaining('Restart Nuphos on it from its Help menu'),
    })
    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'codex', old.value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'agent_update_unsupported',
    })
    const unstaged = reporting({
      app: { version: '0.40.0', update: { version: '0.41.0', ready: false } },
    })

    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'runtime', unstaged.value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'app_update_not_ready',
    })
    expect([...old.calls.updated, ...old.calls.agents, ...unstaged.calls.updated]).toEqual([])
  })

  test('an offline computer is started when it starts on request, and updated once it is back', async () => {
    const asleep = deps({ status: async () => undefined, wake: async () => true })

    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'runtime', asleep.value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'runtime_offline',
      message: expect.stringContaining('starting'),
    })
    const off = deps({ status: async () => undefined })

    await expect(
      requestComputerUpdate('t1', 'manager', pc1, 'codex', off.value),
    ).rejects.toMatchObject({
      status: 409,
      code: 'runtime_offline',
      message: expect.stringContaining('Turn it on'),
    })
    expect(off.calls.woken).toEqual([{ userId: 'u1', deviceId: 'pc-1' }])
    expect([...asleep.calls.updated, ...off.calls.agents]).toEqual([])
  })
})
