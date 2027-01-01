import { beforeEach, describe, expect, test } from 'bun:test'

import { mergeAgentRegistry, reportedAgents } from '@/lib/agent/devices/agent-registry'
import { localRuntimeId, parseLocalRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { localRuntimeStatusSchema } from '@/lib/agent/devices/local-runtime/protocol'
import { unavailableReason } from '@/lib/agent/thread-runtime'
import { real, useObservability } from '@/lib/test/doubles/observability'

import { listOwnLocalRuntimes, resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { localRuntimeModels } from './local-runtime-report'
import { requireRuntimeInstance } from './runtime-catalog'
import { runtimeGone } from './runtime-refusal'

import type { LocalRuntimeCatalogDeps } from './local-runtime-catalog'
import type { RegisteredAgent } from '@/lib/agent/devices/agent-registry'
import type { LocalRuntimePresence } from '@/lib/agent/devices/local-runtime/presence'
import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { AgentDevice } from '@/lib/agent/devices/store'

const ref = { userId: 'owner', deviceId: 'mac-1', provider: 'claude-code' as const }
const runtimeId = localRuntimeId(ref)

let teams: Set<string>
let presence: LocalRuntimePresence | null
let refused: Set<string>

function device(userId: string, deviceId: string, label: string): AgentDevice {
  return {
    userId,
    deviceId,
    label,
    platform: 'darwin',
    allowLocalExec: false,
    listsAgents: true,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
  }
}

const deps: LocalRuntimeCatalogDeps = {
  access: {
    getDevice: async (owner, id) =>
      owner === 'owner' && id === 'mac-1' ? device(owner, id, 'Olivia’s MacBook') : null,
    listDevices: async (owner) =>
      owner === 'owner' ? [device(owner, 'mac-1', 'Olivia’s MacBook')] : [],
    listBoxes: async () => [],
    listGranted: () => Promise.resolve([]),
    findGranted: () => Promise.resolve([]),
    role: async (actor, team) => (teams.has(`${actor}:${team}`) ? 'EDITOR' : null),
  },
  isMember: async (userId, teamId) => teams.has(`${userId}:${teamId}`),
  getPresence: async () => presence,
  signInRefused: async () => refused,
}

function online(loggedIn: boolean | null = true, codex = false): LocalRuntimePresence {
  const agent = { cli: { installed: true, loggedIn } }

  return {
    conn: 'c1',
    seenAt: Date.now(),
    status: {
      agents: { 'claude-code': agent, ...(codex ? { codex: agent } : {}) },
      backendUrl: 'http://127.0.0.1:4000',
    },
  }
}

/** The owner's computer, with these agents in its registry. */
function registered(...providers: string[]): LocalRuntimeCatalogDeps {
  const agents = providers.map((provider) => ({ provider, signedIn: true })) as RegisteredAgent[]

  return {
    ...deps,
    access: {
      ...deps.access,
      getDevice: async (owner, id) => {
        const found = await deps.access.getDevice(owner, id)

        return found && { ...found, agents }
      },
    },
  }
}

beforeEach(() => {
  teams = new Set(['owner:t1', 'teammate:t1'])
  presence = online()
  refused = new Set()
})

describe('local runtime catalog', () => {
  test('the owner sees their computer in any team they belong to', async () => {
    const [listed] = await listOwnLocalRuntimes('t1', 'owner', deps)

    expect(listed).toMatchObject({
      id: runtimeId,
      kind: 'local',
      label: 'Claude Code in Olivia’s MacBook',
      local: { ownerUserId: 'owner', deviceId: 'mac-1', signedIn: true },
    })
    expect(await listOwnLocalRuntimes('t2', 'owner', deps)).toEqual([])
  })

  test('an agent whose sign-in was refused is marked, and stays usable', async () => {
    refused = new Set([runtimeId])
    const inventory = (loggedIn: boolean | null) => {
      const { status, ...rest } = online(loggedIn)

      return { ...rest, status: { agents: status?.agents ?? {}, agentInventory: [] } }
    }
    const listing = async () => (await listOwnLocalRuntimes('t1', 'owner', deps))[0]?.local

    for (const reported of [true, null]) {
      presence = inventory(reported)
      expect(await listing()).toMatchObject({ signedIn: reported, signInRefused: true })
      // A sub-task still starts there: its turn is what can clear the refusal.
      const local = await listing()

      expect(local && unavailableReason({ provider: 'claude-code', local })).toBeUndefined()
    }

    presence = inventory(false)
    expect(await listing()).toMatchObject({ signedIn: false })
    expect((await listing())?.signInRefused).toBeUndefined()
  })

  test('a computer that opens its desktop on request says so', async () => {
    expect((await listOwnLocalRuntimes('t1', 'owner', deps))[0]?.local.desktopOpen).toBeUndefined()
    const { status } = online()

    presence = { ...online(), status: { agents: status?.agents ?? {}, desktopOpen: true } }
    expect((await listOwnLocalRuntimes('t1', 'owner', deps))[0]?.local.desktopOpen).toBe(true)
  })

  test('Native ACP agents are listed, and a signed-out one can still be signed in', async () => {
    const signedOut = { cli: { installed: true, loggedIn: false } }

    presence = {
      conn: 'c1',
      seenAt: Date.now(),
      status: {
        agents: { grok: signedOut, antigravity: signedOut, opencode: signedOut },
        agentInventory: ['grok', 'antigravity', 'opencode'],
      },
    }
    const listed = await listOwnLocalRuntimes('t1', 'owner', deps)

    expect(listed.map(({ id, provider, label }) => ({ id, provider, label }))).toEqual([
      { id: 'local_owner_mac-1_grok', provider: 'grok', label: 'Grok Build in Olivia’s MacBook' },
      {
        id: 'local_owner_mac-1_antigravity',
        provider: 'antigravity',
        label: 'Antigravity in Olivia’s MacBook',
      },
      {
        id: 'local_owner_mac-1_opencode',
        provider: 'opencode',
        label: 'OpenCode in Olivia’s MacBook',
      },
    ])
    for (const provider of ['grok', 'antigravity', 'opencode'] as const) {
      const id = localRuntimeId({ ...ref, provider })
      const endpoint = await resolveLocalRuntimeEndpoint('t1', id, 'owner', 'login', deps)

      // The provider tells the backend to speak to the image's ACP shim.
      expect(endpoint.provider).toBe(provider)
      expect(parseLocalRuntimeUrl(endpoint.url)?.provider).toBe(provider)
      await expect(
        resolveLocalRuntimeEndpoint('t1', id, 'owner', 'transport', deps),
      ).rejects.toMatchObject({ code: 'runtime_login_required' })
    }
  })

  test('an agent is listed under the name in its registry, not the one its computer reports', async () => {
    const work = '11111111-1111-4111-8111-111111111111'
    const named = {
      ...device('owner', 'mac-1', 'Olivia’s MacBook'),
      agents: [
        { provider: 'claude-code', label: 'Main', signedIn: true },
        { provider: 'claude-code', instanceId: work, label: 'Review', signedIn: true },
      ] as RegisteredAgent[],
    }
    const cli = { cli: { installed: true, loggedIn: true } }
    const custom = { cli: { ...cli.cli, customProvider: 'gw.example.com' } }

    presence = {
      ...online(),
      status: {
        agents: { 'claude-code': custom },
        instances: [{ instanceId: work, provider: 'claude-code', label: 'Claude Code', ...cli }],
      },
    }
    const listed = await listOwnLocalRuntimes('t1', 'owner', {
      ...deps,
      access: { ...deps.access, listDevices: async () => [named] },
    })

    // Each shows the custom provider it runs on itself.
    expect(listed.map(({ local }) => local.customProvider)).toEqual(['gw.example.com', undefined])
    expect(listed.map(({ label, local }) => [label, local.agentLabel, local.online])).toEqual([
      ['Main in Olivia’s MacBook', 'Main', true],
      ['Review in Olivia’s MacBook', 'Review', true],
    ])

    // A cleared name is the provider's, whatever the computer reports.
    named.agents[1] = { provider: 'claude-code', instanceId: work, signedIn: true }
    const cleared = await listOwnLocalRuntimes('t1', 'owner', {
      ...deps,
      access: { ...deps.access, listDevices: async () => [named] },
    })

    expect(cleared[1]).toMatchObject({ label: 'Claude Code in Olivia’s MacBook' })
    expect(cleared[1]?.local.agentLabel).toBeUndefined()
  })

  test('a host from before its inventory shows an agent only once it was signed in', async () => {
    const signedOut = { cli: { installed: true, loggedIn: false } }
    const known = {
      ...device('owner', 'mac-1', 'Olivia’s MacBook'),
      agents: [{ provider: 'claude-code', signedIn: true }] as RegisteredAgent[],
    }
    const status = { agents: { 'claude-code': signedOut, grok: signedOut, opencode: signedOut } }
    const listed = async (agentInventory?: string[]) => {
      presence = {
        ...online(),
        status: { ...status, ...(agentInventory ? { agentInventory } : {}) },
      }
      const instances = await listOwnLocalRuntimes('t1', 'owner', {
        ...deps,
        access: { ...deps.access, listDevices: async () => [known] },
      })

      return instances.map(({ provider }) => provider)
    }

    expect(await listed()).toEqual(['claude-code'])
    // An updated host reports only the agents it lists, each one shown.
    expect(await listed(['claude-code', 'grok', 'opencode'])).toEqual([
      'claude-code',
      'grok',
      'opencode',
    ])
  })

  test('a teammate never sees another member’s local agent', async () => {
    expect(await listOwnLocalRuntimes('t1', 'teammate', deps)).toEqual([])
  })

  test('a teammate cannot run the owner’s local agent, even in a shared team', async () => {
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'teammate', 'transport', deps),
    ).rejects.toMatchObject({ status: 404, code: 'runtime_not_found' })
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'teammate', 'control', deps),
    ).rejects.toMatchObject({ status: 404, code: 'runtime_not_found' })
  })

  test('resolves a tunnel address scoped to the team and purpose for the owner', async () => {
    const endpoint = await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'control', deps)

    expect(endpoint).toMatchObject({
      runtimeId,
      authKey: 'control',
      external: true,
      local: { userId: ref.userId, deviceId: ref.deviceId, windows: false },
      backendUrl: 'http://127.0.0.1:4000',
    })
    expect(parseLocalRuntimeUrl(endpoint.url)).toEqual({
      ...ref,
      teamId: 't1',
      actorId: ref.userId,
    })
  })

  test('the endpoint names the Nuphos the computer reports running', async () => {
    const hostOf = async (reported: Record<string, unknown>, client?: string) => {
      presence = { ...online(), client, status: { ...online().status!, ...reported } }

      return await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'control', deps)
    }

    expect(await hostOf({ app: { version: '0.180.0' } })).toMatchObject({
      host: { app: 'desktop', version: '0.180.0' },
    })
    // A self-updating CLI host also reports its own version as `app`.
    expect(await hostOf({ cliVersion: '0.41.7', app: { version: '0.41.7' } })).toMatchObject({
      host: { app: 'cli', version: '0.41.7' },
    })
    expect(await hostOf({}, 'nuphos-desktop/0.119.2')).toMatchObject({
      host: { app: 'desktop', version: '0.119.2' },
    })
    expect(await hostOf({})).not.toHaveProperty('host')
  })

  test('each agent the computer runs is its own option with its own provider', async () => {
    presence = online(true, true)
    const listed = await listOwnLocalRuntimes('t1', 'owner', deps)

    expect(listed.map((instance) => [instance.label, instance.provider])).toEqual([
      ['Claude Code in Olivia’s MacBook', 'claude-code'],
      ['Codex in Olivia’s MacBook', 'codex'],
    ])
    const codex = await resolveLocalRuntimeEndpoint(
      't1',
      listed[1]?.id ?? '',
      'owner',
      'transport',
      deps,
    )

    expect(codex.provider).toBe('codex')
    expect(parseLocalRuntimeUrl(codex.url)).toMatchObject({ provider: 'codex' })
  })

  test('an agent the computer is not running is offline even while its tunnel is up', async () => {
    const codexId = localRuntimeId({ ...ref, provider: 'codex' })

    await expect(
      resolveLocalRuntimeEndpoint('t1', codexId, 'owner', 'transport', registered('codex')),
    ).rejects.toMatchObject({ code: 'runtime_offline', details: { cause: 'agent_unreported' } })
    // One its computer never registered, or removed, is gone rather than offline.
    await expect(
      resolveLocalRuntimeEndpoint('t1', codexId, 'owner', 'transport', deps),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
  })

  test('a connected computer without the agent says why, instead of that it is offline', async () => {
    const codexId = localRuntimeId({ ...ref, provider: 'codex' })
    const presence = online()

    presence.status!.agentErrors = { codex: 'The agent failed to start.' }
    const found = registered('codex')
    const connected = {
      ...found,
      access: {
        ...found.access,
        listDevices: async (owner: string) => {
          const codex = await found.access.getDevice(owner, 'mac-1')

          return codex ? [codex] : []
        },
      },
      getPresence: async () => presence,
    }

    await expect(
      resolveLocalRuntimeEndpoint('t1', codexId, 'owner', 'transport', connected),
    ).rejects.toThrow('though its computer is connected. The agent failed to start.')
    const listed = await listOwnLocalRuntimes('t1', 'owner', connected)

    expect(listed.find((runtime) => runtime.id === codexId)?.local).toMatchObject({
      online: false,
      probeError: 'The agent failed to start.',
    })
  })

  test('an agent of its own a host lists signed out waits for its computer while it is offline', async () => {
    const codexId = localRuntimeId({ ...ref, provider: 'codex' })
    const report = {
      agents: {
        'claude-code': { cli: { installed: true, loggedIn: true } },
        codex: { cli: { installed: true, loggedIn: false } },
      },
      agentInventory: ['claude-code', 'codex'],
    } as LocalRuntimeStatus
    // What the computer's record keeps from its last report before it went offline.
    const agents = mergeAgentRegistry([], reportedAgents(report), report) ?? []
    const withRecord = (found: AgentDevice | null) => found && { ...found, agents }
    const recorded: LocalRuntimeCatalogDeps = {
      ...deps,
      access: {
        ...deps.access,
        getDevice: async (owner, id) => withRecord(await deps.access.getDevice(owner, id)),
        listDevices: async (owner) =>
          (await deps.access.listDevices(owner)).map((found) => ({ ...found, agents })),
      },
    }

    presence = null
    expect(
      (await listOwnLocalRuntimes('t1', 'owner', recorded)).map(({ id, local }) => [
        id,
        local.online,
        local.signedIn,
      ]),
    ).toEqual([
      [runtimeId, false, true],
      [codexId, false, false],
    ])
    await expect(
      resolveLocalRuntimeEndpoint('t1', codexId, 'owner', 'transport', recorded),
    ).rejects.toMatchObject({ code: 'runtime_offline', details: { cause: 'no_presence' } })
  })

  test('an agent of its own on a host from before its inventory waits for its computer', async () => {
    const codexId = localRuntimeId({ ...ref, provider: 'codex' })
    const older: LocalRuntimeCatalogDeps = {
      ...deps,
      access: {
        ...deps.access,
        getDevice: async (owner, id) => {
          const found = await deps.access.getDevice(owner, id)

          return found && { ...found, listsAgents: undefined }
        },
      },
    }

    // Its host never said which agents it has, so one never seen signed in may still be there.
    presence = null
    await expect(
      resolveLocalRuntimeEndpoint('t1', codexId, 'owner', 'transport', older),
    ).rejects.toMatchObject({ code: 'runtime_offline', details: { cause: 'no_presence' } })
    // An added agent still needs to be in its record.
    const added = localRuntimeId({
      ...ref,
      provider: 'codex',
      instanceId: '77777777-7777-4777-8777-777777777777',
    })

    await expect(
      resolveLocalRuntimeEndpoint('t1', added, 'owner', 'transport', older),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
  })

  test('a team the owner is not in, or has left, is refused at the next request', async () => {
    await expect(
      resolveLocalRuntimeEndpoint('t2', runtimeId, 'owner', 'transport', deps),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
    teams.clear()
    expect(await listOwnLocalRuntimes('t1', 'owner', deps)).toEqual([])
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', deps),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
  })

  test('a computer without a connected tunnel is not offered and refuses turns', async () => {
    presence = null

    expect(await listOwnLocalRuntimes('t1', 'owner', deps)).toEqual([])
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', registered('claude-code')),
    ).rejects.toMatchObject({ code: 'runtime_offline', details: { cause: 'no_presence' } })
  })

  test('an unusable CLI reports its probe failure on a conversation turn', async () => {
    const message =
      "DeepSeek Harness couldn't start on this computer. It needs Node.js 24.9 or newer, and this computer has v20.20.2. Update Node.js, then try again."

    presence = {
      ...online(),
      status: {
        agents: {
          'claude-code': { cli: { installed: false, loggedIn: false, probeError: message } },
        },
      },
    }
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', deps),
    ).rejects.toMatchObject({
      code: 'runtime_not_installed',
      message,
    })
  })

  test('an unusable CLI exposes its existing guidance in the runtime catalog', async () => {
    const message =
      "DeepSeek Harness couldn't start on this computer. Update Node.js, then try again."

    presence = {
      ...online(),
      status: {
        agents: {
          dsh: { cli: { installed: false, loggedIn: false, probeError: message } },
        },
      },
    }
    const known = {
      ...device('owner', 'mac-1', 'Olivia’s MacBook'),
      agents: [{ provider: 'dsh', signedIn: true }] as RegisteredAgent[],
    }
    const catalogDeps = { ...deps, access: { ...deps.access, listDevices: async () => [known] } }

    expect((await listOwnLocalRuntimes('t1', 'owner', catalogDeps))[0]?.local).toMatchObject({
      probeError: message,
    })
  })

  test('says when a runtime signed in with an API key, and only while it is signed in', async () => {
    const claude = async (loggedIn: boolean) => {
      presence = {
        ...online(),
        status: { agents: { 'claude-code': { cli: { installed: true, loggedIn, apiKey: true } } } },
      }
      const rows = await listOwnLocalRuntimes('t1', 'owner', deps)

      return rows.find((row) => row.provider === 'claude-code')?.local
    }

    expect(await claude(true)).toMatchObject({ apiKey: true })
    expect(await claude(false)).not.toHaveProperty('apiKey')
  })

  test('a signed-out CLI refuses turns with its own reason', async () => {
    presence = online(false)

    for (const purpose of ['transport', 'steer'] as const)
      await expect(
        resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', purpose, deps),
      ).rejects.toMatchObject({
        code: 'runtime_login_required',
        message: 'Sign in to Claude Code from the Runtimes page before it can run conversations.',
      })
    // A status read still reaches it: a queued wake is not held as if its computer were away.
    expect(
      (await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'control', deps)).authKey,
    ).toBe('control')
  })

  test('an agent removed while its computer was offline is gone, not waiting for it', async () => {
    presence = null
    const removing: LocalRuntimeCatalogDeps = {
      ...deps,
      access: {
        ...deps.access,
        getDevice: async (owner, id) => ({
          ...device(owner, id, 'Olivia’s MacBook'),
          removedAgents: [
            {
              id: 'r1',
              agent: { provider: 'claude-code' },
              actorId: 'owner',
              teamId: 't1',
              at: new Date(0),
            },
          ],
        }),
      },
    }

    // Not runtime_offline, which would wake a Box and queue the message for an agent it deletes.
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', removing),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
  })

  test('an added agent removed from its computer is gone, while one it still has is only offline', async () => {
    const INSTANCE = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
    const added = localRuntimeId({ ...ref, instanceId: INSTANCE })
    const keeping: LocalRuntimeCatalogDeps = {
      ...deps,
      access: {
        ...deps.access,
        getDevice: async (owner, id) => ({
          ...device(owner, id, 'Olivia’s MacBook'),
          agents: [{ provider: 'claude-code', instanceId: INSTANCE, signedIn: true }],
        }),
      },
    }

    // The computer is online with its other agents; conversations left on this one must move.
    await expect(
      resolveLocalRuntimeEndpoint('t1', added, 'owner', 'transport', deps),
    ).rejects.toMatchObject({ code: 'runtime_not_found' })
    await expect(
      resolveLocalRuntimeEndpoint('t1', added, 'owner', 'transport', keeping),
    ).rejects.toMatchObject({ code: 'runtime_offline' })
    // Its sign-in reaches an agent added a moment ago, before any report or record of it.
    expect((await resolveLocalRuntimeEndpoint('t1', added, 'owner', 'login', deps)).authKey).toBe(
      'control',
    )
  })
})

describe('team Box runtime authorization before transport', () => {
  test('uses the persistent owner, lets whoever it is shared with sign in, and denies revoked use, missing membership and forged owner', async () => {
    const box = {
      ...device('host', 'box', 'Shared'),
      box: {
        provider: 'instabox' as const,
        teamId: 't1',
        createdBy: 'creator',
      },
      access: [
        { teamId: 't1', everyone: false, userIds: ['teammate'], managerIds: [] as string[] },
      ],
    }
    const id = localRuntimeId({ userId: 'host', deviceId: 'box', provider: 'claude-code' })
    const calls: string[] = []
    const shared: LocalRuntimeCatalogDeps = {
      ...deps,
      access: { ...deps.access, listBoxes: async () => [box] },
      getPresence: async (owner) => {
        calls.push(`presence:${owner}`)

        return online()
      },
    }

    expect(
      (await resolveLocalRuntimeEndpoint('t1', id, 'teammate', 'transport', shared)).local,
    ).toEqual({ userId: 'host', deviceId: 'box', windows: false })
    expect(calls).toEqual(['presence:host'])
    // Anyone the Box is shared with may sign its agent in.
    expect((await resolveLocalRuntimeEndpoint('t1', id, 'teammate', 'login', shared)).authKey).toBe(
      'control',
    )
    calls.length = 0
    await expect(
      resolveLocalRuntimeEndpoint('t2', id, 'teammate', 'transport', shared),
    ).rejects.toMatchObject({ status: 404 })
    const forged = localRuntimeId({
      userId: 'someone-else',
      deviceId: 'box',
      provider: 'claude-code',
    })

    await expect(
      resolveLocalRuntimeEndpoint('t1', forged, 'teammate', 'control', shared),
    ).rejects.toMatchObject({ status: 404 })
    box.access[0]!.userIds = []
    for (const purpose of ['transport', 'control', 'login'] as const)
      await expect(
        resolveLocalRuntimeEndpoint('t1', id, 'teammate', purpose, shared),
      ).rejects.toMatchObject({ status: 404 })
    box.access[0]!.userIds = ['teammate']
    teams.delete('teammate:t1')
    await expect(
      resolveLocalRuntimeEndpoint('t1', id, 'teammate', 'transport', shared),
    ).rejects.toMatchObject({ status: 404 })
    expect(calls).toEqual([])
  })

  test('an offline Box answers runtime_offline at once; the session queue waits for it', async () => {
    const box = {
      ...device('host', 'box', 'Shared'),
      agents: [{ provider: 'claude-code', signedIn: true }] as RegisteredAgent[],
      box: {
        provider: 'instabox' as const,
        teamId: 't1',
        createdBy: 'host',
      },
      access: [
        { teamId: 't1', everyone: true, userIds: [] as string[], managerIds: [] as string[] },
      ],
    }
    const id = localRuntimeId({ userId: 'host', deviceId: 'box', provider: 'claude-code' })
    const offline: LocalRuntimeCatalogDeps = {
      ...deps,
      access: { ...deps.access, listBoxes: async () => [box] },
      getPresence: async () => null,
    }

    await expect(
      resolveLocalRuntimeEndpoint('t1', id, 'teammate', 'transport', offline),
    ).rejects.toMatchObject({ status: 409, code: 'runtime_offline' })
  })

  test('catalog uses owner presence and excludes a Box returned from a different team', async () => {
    const box = {
      ...device('host', 'box', 'Shared'),
      box: {
        provider: 'instabox' as const,
        teamId: 't1',
      },
      access: [
        { teamId: 't1', everyone: false, userIds: ['teammate'], managerIds: [] as string[] },
      ],
    }
    const owners: string[] = []
    const shared: LocalRuntimeCatalogDeps = {
      ...deps,
      access: { ...deps.access, listBoxes: async () => [box] },
      getPresence: async (owner) => {
        owners.push(owner)

        return online()
      },
    }

    expect((await listOwnLocalRuntimes('t1', 'teammate', shared))[0]?.local.ownerUserId).toBe(
      'host',
    )
    expect(owners).toEqual(['host'])
    // Handed over to someone else, it names its new owner but still dials the transport owner.
    const handedOver = { ...box, box: { ...box.box, createdBy: 'heir' } }
    const listed = await listOwnLocalRuntimes('t1', 'teammate', {
      ...shared,
      access: { ...shared.access, listBoxes: async () => [handedOver] },
    })

    expect(listed[0]?.local.ownerUserId).toBe('heir')
    expect(listed[0]?.id.startsWith('local_host_box')).toBe(true)
    expect(listed[0]?.label).not.toContain('(shared)')
    // The team's, not someone else's: run on as one's own.
    expect(listed[0]?.local.shared).toBeUndefined()
    box.box.teamId = 't2'
    expect(await listOwnLocalRuntimes('t1', 'teammate', shared)).toEqual([])
  })
})

describe('a computer that reports settings without a model list', () => {
  beforeEach(() => {
    teams = new Set(['owner:t1'])
  })

  /** A Grok Build report: effort, no models, and its one entry under `default`. */
  function grokPresence(): LocalRuntimePresence {
    return {
      conn: 'c1',
      seenAt: Date.now(),
      status: {
        agents: {
          grok: {
            cli: { installed: true, loggedIn: true },
            models: {
              models: [],
              defaultModel: '',
              controlsOnly: true,
              controls: {
                default: {
                  effort: [
                    { value: 'high', name: 'High' },
                    { value: 'low', name: 'Low' },
                  ],
                  fast: [],
                  defaultEffort: 'high',
                },
              },
            },
          },
        },
      },
    }
  }

  test('its effort reaches the catalog, instead of being lost with the missing model id', async () => {
    presence = grokPresence()
    const catalog = await localRuntimeModels(
      localRuntimeId({ ...ref, provider: 'grok' }),
      undefined,
      {
        getPresence: async () => presence,
      },
    )

    // No models to pick, but the effort the runtime does offer is still a setting.
    expect(catalog.models).toEqual([])
    expect(catalog.controls?.effort.map((choice) => choice.value)).toEqual(['high', 'low'])
    expect(catalog.controls?.defaultEffort).toBe('high')
    // The catalog schema wants a non-empty `modelId`; this report names no model.
    expect(catalog.controls?.modelId).toBeUndefined()
  })

  test('a concrete model asked of it gets no controls, since it advertised none', async () => {
    presence = grokPresence()
    const catalog = await localRuntimeModels(
      localRuntimeId({ ...ref, provider: 'grok' }),
      'gpt-5',
      { getPresence: async () => presence },
    )

    expect(catalog.models).toEqual([])
    expect(catalog.controls).toBeUndefined()
  })

  test('a report that does name a model still resolves its controls by that model', async () => {
    presence = {
      conn: 'c1',
      seenAt: Date.now(),
      status: {
        agents: {
          'claude-code': {
            cli: { installed: true, loggedIn: true },
            models: {
              models: [{ id: 'opus', name: 'Opus' }],
              defaultModel: 'opus',
              controls: {
                opus: {
                  effort: [{ value: 'xhigh', name: 'Extra high' }],
                  fast: [],
                  defaultEffort: 'xhigh',
                },
              },
            },
          },
        },
      },
    }
    const catalog = await localRuntimeModels(runtimeId, undefined, {
      getPresence: async () => presence,
    })

    expect(catalog.models.map((entry) => entry.id)).toEqual(['opus'])
    expect(catalog.controls?.modelId).toBe('opus')
  })

  test('a 417-model catalog, as it arrives over the wire, reaches the picker whole', async () => {
    const models = Array.from({ length: 417 }, (_, i) => ({
      id: `openrouter/vendor-${i}/model-${i}`,
      name: `Vendor ${i}: Model ${i}`,
      description: 'A model offered by a provider.',
    }))
    // What the computer sends is JSON; parse it with the schema the tunnel uses.
    const status = localRuntimeStatusSchema.parse(
      JSON.parse(
        JSON.stringify({
          agents: {
            'claude-code': {
              cli: { installed: true, loggedIn: true },
              models: { models, defaultModel: models[0]?.id, controls: {} },
            },
          },
        }),
      ),
    )

    presence = { conn: 'c1', seenAt: Date.now(), status }
    const catalog = await localRuntimeModels(runtimeId, undefined, {
      getPresence: async () => presence,
    })

    expect(catalog.models).toHaveLength(417)
    expect(catalog.reason).toBeUndefined()
  })
})

describe('who an agent is signed in as', () => {
  const at = new Date('2026-11-13T00:00:00Z')
  const signedInAs = (endedAt?: Date): LocalRuntimeCatalogDeps => {
    const mac = {
      ...device('owner', 'mac-1', 'Olivia’s MacBook'),
      signIns: [
        {
          agent: 'claude-code',
          userId: 'owner',
          teamId: 't1',
          at,
          ...(endedAt ? { endedAt } : {}),
        },
      ],
    }

    return {
      ...deps,
      access: { ...deps.access, getDevice: async () => mac, listDevices: async () => [mac] },
    }
  }

  test('the listing says who signed the agent in through Nuphos', async () => {
    const [listed] = await listOwnLocalRuntimes('t1', 'owner', signedInAs())

    expect(listed?.local).toMatchObject({
      signedIn: true,
      signedInBy: { userId: 'owner', at: at.toISOString() },
    })
  })

  test('an ended sign-in runs nothing until someone who manages the computer signs in again', async () => {
    const ended = signedInAs(at)
    const [listed] = await listOwnLocalRuntimes('t1', 'owner', ended)

    expect(listed?.local.signedIn).toBe(false)
    expect(listed?.local.signedInBy).toBeUndefined()
    // The Desktop then renews it through Nuphos, not the CLI's own login.
    expect(listed?.local.signInEnded).toBe(true)
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', ended),
    ).rejects.toMatchObject({ status: 409, code: 'runtime_login_required' })
    expect(
      (await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'login', ended)).authKey,
    ).toBe('control')
  })

  test('a turn still running when its sign-in ended can be stopped, not steered', async () => {
    const ended = signedInAs(at)

    expect(
      (await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'control', ended)).authKey,
    ).toBe('control')
    // Steering is new input on the ended sign-in, so it waits for a new one, like a turn.
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'steer', ended),
    ).rejects.toMatchObject({ status: 409, code: 'runtime_login_required' })
    expect(
      (await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'steer', signedInAs())).authKey,
    ).toBe('control')
    // Still only for someone who may use the computer.
    await expect(
      resolveLocalRuntimeEndpoint('t1', runtimeId, 'teammate', 'control', ended),
    ).rejects.toMatchObject({ status: 404, code: 'runtime_not_found' })
  })
})

// #3807: a computer without a model list got "send a message to start" in its picker.
describe('a computer without a model list says why', () => {
  const reason = async (report: LocalRuntimePresence | null) =>
    (await localRuntimeModels(runtimeId, undefined, { getPresence: async () => report })).reason

  test('a signed-in agent whose list has not arrived has not reported it yet', async () => {
    expect(await reason(online(true))).toBe('unreported')
  })

  test('a signed-out agent is signed out, not late with its list', async () => {
    expect(await reason(online(false))).toBe('signed-out')
  })

  test('a computer that has not reported at all has not reported its list', async () => {
    expect(await reason(null)).toBe('unreported')
  })

  // #4261: a list the computer tried and failed to read was offered as one still on its
  // way, so the picker told people to try again in a moment for a list nobody was bringing.
  test('an agent whose computer could not read its models says so, not "in a moment"', async () => {
    const report = online(true)
    const status = report.status!
    const agent = status.agents['claude-code']!

    expect(
      await reason({
        ...report,
        status: {
          ...status,
          agents: {
            'claude-code': {
              ...agent,
              models: { models: [], defaultModel: '', controls: {}, failed: true },
            },
          },
        },
      }),
    ).toBe('undiscovered')
  })
})

describe('each runtime_not_found logs the check that decided it', () => {
  const INSTANCE = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
  let logged: unknown[] = []

  useObservability({
    logEvent: (level, event, fields) => {
      if (event === 'agent.runtime.not_found') logged.push({ level, ...fields })
      else real.logEvent(level, event, fields)
    },
  })
  beforeEach(() => {
    logged = []
  })

  /** Refused the same way whatever the check, with only the log saying which one. */
  async function refusal(attempt: Promise<unknown>) {
    const error = await attempt.catch((refused: unknown) => refused)

    expect(error).toMatchObject({ status: 404, code: 'runtime_not_found', details: undefined })
    expect((error as Error).message).toBe(runtimeGone().message)

    return logged.splice(0)
  }

  test('an id that is not a local runtime, and a team the person is not in', async () => {
    expect(
      await refusal(resolveLocalRuntimeEndpoint('t1', 'local_bad', 'owner', 'transport', deps)),
    ).toEqual([
      {
        level: 'info',
        reason: 'invalid_id',
        team_id: 't1',
        runtime_id: 'local_bad',
        purpose: 'transport',
      },
    ])
    expect(
      await refusal(resolveLocalRuntimeEndpoint('t2', runtimeId, 'owner', 'steer', deps)),
    ).toEqual([
      {
        level: 'info',
        reason: 'not_member',
        team_id: 't2',
        runtime_id: runtimeId,
        runtime_kind: 'computer_agent',
        purpose: 'steer',
      },
    ])
  })

  test('a computer not shared with them, and a Box under a forged owner', async () => {
    expect(
      await refusal(resolveLocalRuntimeEndpoint('t1', runtimeId, 'teammate', 'control', deps)),
    ).toEqual([
      {
        level: 'info',
        reason: 'no_access',
        team_id: 't1',
        runtime_id: runtimeId,
        runtime_kind: 'computer_agent',
        purpose: 'control',
      },
    ])
    const box = {
      ...device('host', 'box', 'Shared'),
      box: { provider: 'instabox' as const, teamId: 't1', createdBy: 'creator' },
      access: [{ teamId: 't1', everyone: false, userIds: ['teammate'], managerIds: [] }],
    }
    const forged = localRuntimeId({ userId: 'someone-else', deviceId: 'box', provider: 'codex' })

    expect(
      await refusal(
        resolveLocalRuntimeEndpoint('t1', forged, 'teammate', 'transport', {
          ...deps,
          access: { ...deps.access, listBoxes: async () => [box] },
        }),
      ),
    ).toEqual([
      {
        level: 'info',
        reason: 'not_owner',
        team_id: 't1',
        runtime_id: forged,
        runtime_kind: 'box',
        purpose: 'transport',
      },
    ])
  })

  test('an agent pending removal, and an added agent its computer no longer keeps', async () => {
    const removing: LocalRuntimeCatalogDeps = {
      ...deps,
      access: {
        ...deps.access,
        getDevice: async (owner, id) => ({
          ...device(owner, id, 'Olivia’s MacBook'),
          removedAgents: [
            {
              id: 'r1',
              agent: { provider: 'claude-code' },
              actorId: 'owner',
              teamId: 't1',
              at: new Date(0),
            },
          ],
        }),
      },
    }
    const added = localRuntimeId({ ...ref, instanceId: INSTANCE })

    expect(
      await refusal(resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', removing)),
    ).toEqual([
      {
        level: 'info',
        reason: 'pending_removal',
        team_id: 't1',
        runtime_id: runtimeId,
        runtime_kind: 'computer_agent',
        purpose: 'transport',
      },
    ])
    expect(
      await refusal(resolveLocalRuntimeEndpoint('t1', added, 'owner', 'transport', deps)),
    ).toEqual([
      {
        level: 'info',
        reason: 'not_kept',
        team_id: 't1',
        runtime_id: added,
        runtime_kind: 'added_agent',
        purpose: 'transport',
      },
    ])
  })

  test('a runtime the team does not list', async () => {
    expect(await refusal(requireRuntimeInstance('t1', 'remote-1'))).toEqual([
      {
        level: 'info',
        reason: 'not_listed',
        team_id: 't1',
        runtime_id: 'remote-1',
        runtime_kind: 'remote',
      },
    ])
  })

  test('a runtime that resolves logs nothing', async () => {
    await resolveLocalRuntimeEndpoint('t1', runtimeId, 'owner', 'transport', deps)

    expect(logged).toEqual([])
  })
})
