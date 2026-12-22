import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useLocalRuntimePresence } from '@/lib/test/doubles/local-runtime-presence'
import type { TeamMembership } from '@/lib/identity/types'
import { describe, expect, test } from 'bun:test'

import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { emptyConnectorCredentialOptions } from '@/routes/agent/credential-options-connectors'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentCredentialOptions } from '@/routes/agent/types'
import type { PreviewToolModule } from '../preview-tool-context'

const options: AgentCredentialOptions = {
  awsRoles: [],
  gcpServiceAccounts: [],
  linodeAccounts: [],
  hetznerAccounts: [],
  tencentAccounts: [],
  aliyunAccounts: [],
  volcengineAccounts: [],
  huaweiAccounts: [],
  azureAccounts: [],
  onpremClusters: [],
  betterStackIntegrations: [],
  uptimeKumaInstances: [],
  linearWorkspaces: [],
  jiraSites: [],
  asanaAccounts: [],
  sentryAccounts: [],
  tailscaleClients: [],
  zeaburProviders: [],
  vantaIntegrations: [],
  secureframeIntegrations: [],
  resendIntegrations: [],
  personalCredentials: [],
  devices: [
    { deviceId: 'mac', label: 'MacBook', platform: 'darwin', available: true },
    { deviceId: 'pc', label: 'Desktop PC', platform: 'win32', available: true },
    // Listed as unavailable, as a computer with local exec off always is.
    { deviceId: 'locked', label: 'Locked', platform: 'darwin', available: false },
    { deviceId: 'asleep', label: 'Asleep', platform: 'darwin', available: false },
    {
      deviceId: 'box',
      label: 'Box',
      platform: 'linux',
      available: false,
      box: { ready: true },
    },
    {
      deviceId: 'broken',
      label: 'Broken box',
      platform: 'linux',
      available: false,
      box: { ready: false },
    },
  ],
  ...emptyConnectorCredentialOptions(),
}

const access: AgentCredentialAccess = {
  awsRoleIds: [],
  gcpServiceAccountIds: [],
  linodeAccountIds: [],
  hetznerAccountIds: [],
  betterStackIntegrationIds: [],
  uptimeKumaInstanceIds: [],
  tailscaleClientIds: [],
  zeaburIds: [],
  vantaIntegrationIds: [],
  secureframeIntegrationIds: [],
  jiraSiteIds: [],
  asanaAccountIds: [],
  deviceIds: ['mac', 'asleep', 'gone', 'box', 'broken', 'locked'],
  updatedAt: new Date(),
  updatedBy: 'u1',
}

const fixture = (deviceId: string) => ({
  userId: 'u1',
  deviceId,
  label: deviceId,
  platform: 'linux',
  // A selected computer whose owner allows no commands on it.
  allowLocalExec: deviceId !== 'locked',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...(deviceId === 'box' ? { box: { provider: 'instabox' as const, teamId: 't1' } } : {}),
})

useAgentDeviceStore({
  getAgentDevice: (_owner, id) => Promise.resolve(fixture(id)),
  listTeamBoxes: () => Promise.resolve([fixture('box')]),
  findGrantedDevices: () => Promise.resolve([]),
})
useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'EDITOR' } as TeamMembership) })

const credentialOptions = useCredentialOptions({
  getAgentCredentialOptions: () => Promise.resolve(options),
})
const credentialAccess = useAgentSessionsShared({
  getAgentCredentialAccess: () => Promise.resolve(access),
})

const presence = createMemoryPresenceStore()

useLocalRuntimePresence({ runtimePresenceStore: () => presence })
let bypass = false

useAutoModeStore({ getSessionBypass: () => Promise.resolve(bypass) })
useAgentRunStore({ getActiveAgentRunForSession: () => Promise.resolve(null) })

const { localExecToolModule, resolveAvailableLocalExecDevices, resolveLocalExecDevices } =
  await import('./local-exec')
const { localBrowserToolModule } = await import('./local-browser')
const { localCuaToolModule } = await import('./local-cua')
const { HOST_TOOLS } = await import('../host-tool-approval')

const ctx = { userId: 'u1', teamId: 't1', sessionId: 'conv-1', locale: 'en' }

describe('localExecToolModule', () => {
  test('advertises local_exec to a client without local tools, such as iOS', async () => {
    const module = await localExecToolModule(ctx)
    const names = module.definitions.map((definition) => (definition as { name: string }).name)

    const tools = [
      'local_upload',
      'local_download',
      'local_terminal',
      'local_exec',
      'vault_list',
      'vault_get',
    ]

    expect(names).toEqual(tools)
    expect(Object.keys(module.handlers(ctx))).toEqual(tools)
  })

  test('opens no Vault item on a selected computer that allows no commands', async () => {
    // Full Access, so the call reaches the device check without an approval card.
    bypass = true
    const module = await localExecToolModule(ctx)
    const result = await module.handlers(ctx).vault_get!({
      label: 'get',
      owner: 'alice',
      item: 'note',
      device: 'locked',
    })

    bypass = false

    expect(result.structuredContent).toEqual({
      error: 'Select an available computer: mac (MacBook), box (Box). Pass device=<deviceId>.',
    })
  })

  test('offers selected devices that are available, and offline Boxes with a wake', async () => {
    const devices = await resolveAvailableLocalExecDevices({ ...ctx, localTools: false })

    expect(devices.map(({ deviceId, label }) => ({ deviceId, label }))).toEqual([
      { deviceId: 'mac', label: 'MacBook' },
      { deviceId: 'box', label: 'Box' },
    ])

    expect(devices.find((d) => d.deviceId === 'mac')?.wake).toBeUndefined()
    expect(typeof devices.find((d) => d.deviceId === 'box')?.wake).toBe('function')
  })
})

test('a shared turn resolves the owner selection instead of the teammate devices', async () => {
  credentialOptions({
    getAgentCredentialOptions: async (_teamId, userId) => {
      expect(userId).toBe('u1')

      return options
    },
  })
  credentialAccess({
    getAgentCredentialAccess: async (agent) => {
      expect(agent.userId).toBe('u1')
      expect(agent.sessionId).toBe('conv-1')

      return access
    },
  })
  const devices = await resolveAvailableLocalExecDevices({
    ...ctx,
    userId: 'teammate',
    conversationOwnerUserId: 'u1',
  })

  expect(devices.map((device) => device.deviceId)).toEqual(['mac', 'box'])
  expect(devices.find((device) => device.deviceId === 'box')?.wake).toBeFunction()
})

test('offers a terminal only on a computer whose runtime reports it can open one', async () => {
  const status = (localTerminal: boolean) => ({ agents: {}, localExec: true, localTerminal })

  await presence.claim('u1', 'mac', 'c1', { conn: 'c1', seenAt: 1, status: status(true) })
  await presence.claim('u1', 'box', 'c2', { conn: 'c2', seenAt: 1, status: status(false) })

  const terminals = await resolveAvailableLocalExecDevices(ctx, 'terminal')
  const devices = await resolveAvailableLocalExecDevices(ctx)

  expect(terminals.map((device) => device.deviceId)).toEqual(['mac'])
  expect(devices.map((device) => device.deviceId)).toEqual(['mac', 'box'])
})

test('says why each other selected computer is not offered', async () => {
  const { unavailable } = await resolveLocalExecDevices(ctx)

  expect(unavailable).toEqual([
    { deviceId: 'locked', label: 'Locked', reason: 'local_exec_off' },
    { deviceId: 'asleep', label: 'Asleep', reason: 'offline' },
    { deviceId: 'broken', label: 'Broken box', reason: 'offline' },
    // Selected, then unshared: no longer listed to the owner.
    { deviceId: 'gone', reason: 'not_shared' },
  ])
})

describe('approval on every runtime', () => {
  const computerTools = {
    local_upload: { label: 'upload', device: 'locked', path: 'notes.txt' },
    local_download: { label: 'download', device: 'locked', groupId: 'g1', path: 'notes.txt' },
    local_terminal: { label: 'open', device: 'locked', action: 'open' },
    local_exec: { label: 'list', device: 'locked', command: 'ls' },
    vault_get: { label: 'get', device: 'locked', owner: 'alice', item: 'note' },
  }
  const automatic = { ...ctx, turnOrigin: 'trigger' as const }

  test.each(
    ['opencode', 'codex', 'claude-code', 'antigravity'].flatMap((agentRuntime) =>
      Object.entries(computerTools).map(([name, args]) => [agentRuntime, name, args] as const),
    ),
  )('an automatic %s turn in Auto mode does not run %s', async (agentRuntime, name, args) => {
    const run = { ...automatic, agentRuntime }
    const result = await (await localExecToolModule(run)).handlers(run)[name]!(args)

    expect((result.content[0] as { text: string }).text).toStartWith(
      `Not run: nuphos-tools: ${name} needs approval`,
    )
    expect(result.isError).toBe(true)
  })
})

describe('every host tool waits for approval', () => {
  const automatic = { ...ctx, turnOrigin: 'trigger' as const, agentRuntime: 'codex' }
  const modules = async () => [
    await localExecToolModule(automatic),
    localCuaToolModule,
    localBrowserToolModule,
  ]

  test('the host tools are exactly the computer and Vault tools these modules define', async () => {
    const names = (await modules()).flatMap((module) =>
      module.definitions.map((definition) => (definition as { name: string }).name),
    )

    const sorted = (list: readonly string[]) => [...list].sort((a, b) => a.localeCompare(b))

    // vault_list names the items only; reading one is vault_get.
    expect(sorted(names.filter((name) => name !== 'vault_list'))).toEqual(sorted(HOST_TOOLS))
  })

  test.each(HOST_TOOLS.map((name) => [name]))('%s is approved before it runs', async (name) => {
    const handlers: ReturnType<PreviewToolModule['handlers']> = Object.assign(
      {},
      ...(await modules()).map((module) => module.handlers(automatic)),
    )
    const result = await handlers[name]!({})

    expect((result.content[0] as { text: string }).text).toStartWith(
      `Not run: nuphos-tools: ${name} needs approval`,
    )
    expect(result.isError).toBe(true)
  })
})
