import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { createDeviceAgentRoutes } from './routes-device-agents'

import type { DeviceAgentRouteDeps } from './routes-device-agents'
import type { AuthVariables } from '@/middleware/auth'

const id = '11111111-1111-4111-8111-111111111111'
const device = {
  userId: 'owner',
  deviceId: 'box',
  label: 'Box',
  platform: 'linux',
  allowLocalExec: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

function app(overrides: Partial<DeviceAgentRouteDeps> = {}) {
  const calls: unknown[] = []
  const deps: DeviceAgentRouteDeps = {
    requireAccess: async () => device,
    isMember: async (_userId, teamId) => teamId === '69e989027ab63e8d6a0ffcb6',
    getPresence: async () => ({
      conn: 'c1',
      seenAt: Date.now(),
      status: { agents: {}, agentInstances: true },
    }),
    createInstance: async (target, instance) => {
      calls.push({ target, instance })

      return instance
    },
    removeInstance: async (target, agent) => {
      calls.push({ target, removed: agent })
    },
    vaultTokens: async (_target, agent) => ({
      ...(agent && { current: { owner: 'owner', item: 'claude' } }),
      vaults: ['owner'],
      tokens: [{ owner: 'owner', ownerName: 'Owner', item: 'claude' }],
    }),
    useVaultToken: async (target, instanceId, token) => {
      calls.push({ target, instanceId, token })
    },
    forgetAgent: async (userId, deviceId, agent) => {
      calls.push({ forgot: [userId, deviceId, agent] })
    },
    renameAgent: async (userId, deviceId, key, label) => {
      calls.push({ renamed: [userId, deviceId, key, label] })

      return key === id || key === 'claude-code'
    },
    setCustomAgent: async (target, agent) => {
      calls.push({ target, custom: agent })
    },
    nameCustomAgent: async (userId, deviceId, label) => {
      calls.push({ named: [userId, deviceId, label] })
    },
    recordAddition: () => Promise.resolve(),
    forgetAddition: () => Promise.resolve(),
    recordRemoval: async (userId, deviceId, removal) => {
      calls.push({ pending: [userId, deviceId, removal] })
    },
    settle: async (userId, deviceId) => {
      calls.push({ settle: [userId, deviceId] })
    },
    ...overrides,
  }
  const server = new Hono<{ Variables: AuthVariables }>()

  server.use('*', async (c, next) => {
    c.set('userId', 'owner')
    await next()
  })
  server.onError((error, c) =>
    c.json({ error: error.message }, 'status' in error ? (error.status as 400) : 500),
  )
  server.route('/', createDeviceAgentRoutes(deps).mount())
  const create = (body: unknown) =>
    server.request('/devices/box/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: '69e989027ab63e8d6a0ffcb6', ...(body as object) }),
    })

  const remove = (instanceId: string, query = '') =>
    server.request(`/devices/box/agents/${instanceId}?teamId=69e989027ab63e8d6a0ffcb6${query}`, {
      method: 'DELETE',
    })

  const rename = (agent: string, label: string) =>
    server.request(`/devices/box/agents/${agent}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: '69e989027ab63e8d6a0ffcb6', label }),
    })

  const putCustom = (body: unknown) =>
    server.request('/devices/box/agents/custom', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: '69e989027ab63e8d6a0ffcb6', ...(body as object) }),
    })
  const tokens = (agent = '') =>
    server.request(`/devices/box/agents/vault-tokens?teamId=69e989027ab63e8d6a0ffcb6${agent}`)
  // Without an agent, the computer's own Claude Code.
  const useToken = (agent: string, token: unknown) =>
    server.request(
      `/devices/box/agents${agent ? '/' + agent : ''}/vault-token?teamId=69e989027ab63e8d6a0ffcb6`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      },
    )

  return { create, putCustom, remove, rename, tokens, useToken, calls }
}

test('create dispatches exact retry id and provider and returns a usable runtime id', async () => {
  const { create, calls } = app()
  const response = await create({ provider: 'claude-code', label: 'Work', instanceId: id })

  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({
    instanceId: id,
    provider: 'claude-code',
    label: 'Work',
    runtimeId: `local_owner_box_claude-code_${id}`,
  })
  expect(calls).toEqual([
    {
      target: {
        userId: 'owner',
        actorId: 'owner',
        deviceId: 'box',
        teamId: '69e989027ab63e8d6a0ffcb6',
      },
      instance: { instanceId: id, provider: 'claude-code', label: 'Work' },
    },
  ])
})

test('adding Antigravity creates an agent of its own, like any other provider', async () => {
  const { create, calls } = app()
  const response = await create({
    provider: 'antigravity',
    label: 'Second account',
    instanceId: id,
  })

  expect(response.status).toBe(201)
  expect(await response.json()).toMatchObject({
    provider: 'antigravity',
    label: 'Second account',
    runtimeId: `local_owner_box_antigravity_${id}`,
  })
  expect(calls).toMatchObject([
    { instance: { instanceId: id, provider: 'antigravity', label: 'Second account' } },
  ])
})

// Adding is what has the computer install a missing CLI, so whoever may add may install.
test('one a computer is shared with adds an agent to it; without access nothing reaches it', async () => {
  const theirs = { ...device, userId: 'someone-else' }
  const managed = app({ requireAccess: async () => theirs })

  expect((await managed.create({ provider: 'claude-code' })).status).toBe(201)
  expect(managed.calls).toMatchObject([{ target: { actorId: 'owner', userId: 'someone-else' } }])

  const refused = app({
    requireAccess: async (_actorId, _teamId, _deviceId, level) => {
      throw Object.assign(new Error(`No ${level} access`), { status: 403 })
    },
  })

  expect((await refused.create({ provider: 'claude-code' })).status).toBe(403)
  expect(refused.calls).toEqual([])
})

test('unknown devices and hosts without instance support never receive create', async () => {
  for (const override of [
    {
      requireAccess: async () => {
        throw Object.assign(new Error('Unavailable'), { status: 404 })
      },
    },
    { getPresence: async () => ({ conn: 'c1', seenAt: Date.now(), status: { agents: {} } }) },
  ]) {
    const { create, calls } = app(override)
    const response = await create({ provider: 'codex' })

    expect([404, 409]).toContain(response.status)
    expect(calls).toEqual([])
  }
})

test('invalid provider and path-shaped instance ids are refused', async () => {
  const { create, calls } = app()

  expect((await create({ provider: 'unknown' })).status).toBe(400)
  expect((await create({ provider: 'codex', instanceId: '../../auth' })).status).toBe(400)
  expect(calls).toEqual([])
})

test('adding takes using the computer, and dispatches to the durable transport owner', async () => {
  const { create, calls } = app({
    requireAccess: async (actorId, teamId, deviceId, level) => {
      expect([actorId, teamId, deviceId, level]).toEqual([
        'owner',
        '69e989027ab63e8d6a0ffcb6',
        'box',
        'use',
      ])

      return { ...device, userId: 'transport-owner' }
    },
  })
  const response = await create({ provider: 'codex', instanceId: id })

  expect(response.status).toBe(201)
  expect(calls).toMatchObject([{ target: { actorId: 'owner', userId: 'transport-owner' } }])
  expect(await response.json()).toMatchObject({
    runtimeId: `local_transport-owner_box_codex_${id}`,
  })
})

test('remove takes using the computer, reaches the transport owner, and refuses an unknown agent', async () => {
  const levels: string[] = []
  const { remove, calls } = app({
    requireAccess: async (_actorId, _teamId, _deviceId, level) => {
      levels.push(level)

      return { ...device, userId: 'transport-owner' }
    },
  })

  expect((await remove(id)).status).toBe(204)
  expect(levels).toEqual(['use'])
  expect(calls).toMatchObject([
    {
      target: { actorId: 'owner', userId: 'transport-owner', deviceId: 'box' },
      removed: { instanceId: id },
    },
    { forgot: ['transport-owner', 'box', { instanceId: id }] },
  ])
  for (const bad of ['default-codex', 'x']) expect((await remove(bad)).status).toBe(400)
  expect(calls).toHaveLength(2)
})

test("a computer's own agent is removed by its host, or kept hidden till it can be", async () => {
  const box = { ...device, box: {} as never }
  const onBox = app({ requireAccess: async () => box })

  expect((await onBox.remove('codex')).status).toBe(204)
  expect(onBox.calls).toMatchObject([
    { removed: { provider: 'codex' } },
    { forgot: ['owner', 'box', { provider: 'codex' }] },
  ])
  // A person's computer that keeps a list of its agents removes one for good (#6501).
  const computer = app({
    getPresence: async () => ({
      conn: 'c1',
      seenAt: Date.now(),
      status: { agents: {}, agentInstances: true, agentInventory: [] },
    }),
  })

  expect((await computer.remove('claude-code')).status).toBe(204)
  expect(computer.calls).toMatchObject([
    { removed: { provider: 'claude-code' } },
    { forgot: ['owner', 'box', { provider: 'claude-code' }] },
  ])
  // One from before would list it again: it stays hidden until it updates and removes it.
  const older = app()

  expect((await older.remove('claude-code')).status).toBe(204)
  expect(older.calls).toEqual([
    { pending: ['owner', 'box', expect.objectContaining({ agent: { provider: 'claude-code' } })] },
    { forgot: ['owner', 'box', { provider: 'claude-code' }] },
    { settle: ['owner', 'box'] },
  ])
})

test('remove without access or on an older host never reaches the host', async () => {
  for (const override of [
    {
      requireAccess: async () => {
        throw Object.assign(new Error('Unavailable'), { status: 404 })
      },
    },
    { getPresence: async () => ({ conn: 'c1', seenAt: Date.now(), status: { agents: {} } }) },
  ]) {
    const { remove, calls } = app(override)

    expect([404, 409]).toContain((await remove(id)).status)
    expect(calls).toEqual([])
  }
})

test('rename takes using the computer, works offline, and names the transport owner’s entry', async () => {
  const levels: string[] = []
  const { rename, calls } = app({
    requireAccess: async (_actorId, _teamId, _deviceId, level) => {
      levels.push(level)

      return { ...device, userId: 'transport-owner' }
    },
    getPresence: async () => null,
  })

  expect((await rename(id, '  Review  ')).status).toBe(200)
  expect((await rename('claude-code', '')).status).toBe(200)
  expect((await rename('codex', 'Mine')).status).toBe(404)
  expect(levels).toEqual(['use', 'use', 'use'])
  expect(calls).toEqual([
    { renamed: ['transport-owner', 'box', id, 'Review'] },
    { renamed: ['transport-owner', 'box', 'claude-code', ''] },
    { renamed: ['transport-owner', 'box', 'codex', 'Mine'] },
  ])
})

// Only its owner may share or rename the computer itself (#7535), never one it is shared with.
const sharedWithMe = (_actorId: string, _teamId: unknown, _deviceId: string, level: string) =>
  level === 'use'
    ? Promise.resolve(device)
    : Promise.reject(Object.assign(new Error('Owner only'), { status: 403 }))

test('whoever the Box is shared with renames its agents', async () => {
  const { rename, calls } = app({ requireAccess: sharedWithMe })

  expect((await rename(id, 'Mine')).status).toBe(200)
  expect(calls).toEqual([{ renamed: ['owner', 'box', id, 'Mine'] }])
})

test("an offline computer's agent is removed now and deleted by the computer later", async () => {
  const { remove, calls } = app({ getPresence: async () => null })
  const response = await remove(id, '&force=true')

  expect(response.status).toBe(204)
  // Marked before it is forgotten, so a report in between cannot register it again.
  expect(calls).toEqual([
    {
      pending: [
        'owner',
        'box',
        {
          id: expect.any(String),
          agent: { instanceId: id },
          actorId: 'owner',
          teamId: '69e989027ab63e8d6a0ffcb6',
          at: expect.any(Date),
        },
      ],
    },
    { forgot: ['owner', 'box', { instanceId: id }] },
    // In case it reconnected while the removal was being saved.
    { settle: ['owner', 'box'] },
  ])
})

test('removing anyway while the computer is online removes the agent from it now', async () => {
  const { remove, calls } = app()
  const response = await remove(id, '&force=true')

  // An agent missing from a connected computer's report: nothing is queued.
  expect(response.status).toBe(204)
  expect(calls).toMatchObject([
    { target: { userId: 'owner', deviceId: 'box' }, removed: { instanceId: id } },
    { forgot: ['owner', 'box', { instanceId: id }] },
  ])
})

test("an offline person's computer's own agent is removed now and deleted by it later", async () => {
  const { remove, calls } = app({ getPresence: async () => null })
  const response = await remove('claude-code')

  expect(response.status).toBe(204)
  expect(calls).toEqual([
    { pending: ['owner', 'box', expect.objectContaining({ agent: { provider: 'claude-code' } })] },
    { forgot: ['owner', 'box', { provider: 'claude-code' }] },
    { settle: ['owner', 'box'] },
  ])
})

test('whoever the computer is shared with removes an agent anyway', async () => {
  const { remove, calls } = app({ getPresence: async () => null, requireAccess: sharedWithMe })

  expect((await remove(id, '&force=true')).status).toBe(204)
  expect(calls).toMatchObject([
    { pending: ['owner', 'box', expect.objectContaining({ agent: { instanceId: id } })] },
    { forgot: ['owner', 'box', { instanceId: id }] },
    { settle: ['owner', 'box'] },
  ])
})

test('whoever the computer is shared with signs its agents in with a Vault token', async () => {
  const { useToken, calls } = app({ requireAccess: sharedWithMe })

  expect((await useToken(id, { owner: 'owner', item: 'claude' })).status).toBe(204)
  expect(calls).toMatchObject([{ instanceId: id, token: { owner: 'owner', item: 'claude' } }])
})

test('an agent the host is too old to know is refused with the update it needs (#5082)', async () => {
  const host = (client: string, status = {}) =>
    app({
      getPresence: async () => ({
        conn: 'c1',
        seenAt: Date.now(),
        client,
        status: { agents: {}, agentInstances: true, ...status },
      }),
    })
  const old = host('nuphos-desktop/0.136.0')
  const response = await old.create({ provider: 'cursor' })

  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({
    error: 'Nuphos on this computer is too old to add Cursor. Update it there, then try again.',
  })
  expect(old.calls).toEqual([])
  // The version a host reports in its status wins over the one it connected with.
  expect(
    (
      await host('nuphos-desktop/0.137.0', { app: { version: '0.132.0' } }).create({
        provider: 'cursor',
      })
    ).status,
  ).toBe(409)
  expect((await host('nuphos-cli/0.29.5').create({ provider: 'cursor' })).status).toBe(409)
  expect((await old.create({ provider: 'codex' })).status).toBe(201)
  expect((await host('nuphos-desktop/0.137.0').create({ provider: 'cursor' })).status).toBe(201)
  expect((await host('nuphos-cli/0.30.0').create({ provider: 'cursor' })).status).toBe(201)
  expect((await host('nuphos-desktop/dev').create({ provider: 'cursor' })).status).toBe(201)
  // CodeBuddy came after the releases below.
  const released = await host('nuphos-desktop/0.146.0').create({ provider: 'codebuddy' })

  expect(released.status).toBe(409)
  expect(await released.json()).toEqual({
    error: 'Nuphos on this computer is too old to add CodeBuddy. Update it there, then try again.',
  })
  expect((await host('nuphos-cli/0.33.0').create({ provider: 'codebuddy' })).status).toBe(409)
  expect((await host('nuphos-desktop/0.147.0').create({ provider: 'codebuddy' })).status).toBe(201)
  expect((await host('nuphos-cli/0.33.1').create({ provider: 'codebuddy' })).status).toBe(201)
  // MiniMax Code came after the releases below.
  const minimax = await host('nuphos-desktop/0.158.0').create({ provider: 'minimax' })

  expect(minimax.status).toBe(409)
  expect((await host('nuphos-cli/0.37.3').create({ provider: 'minimax' })).status).toBe(409)
  expect((await host('nuphos-desktop/0.158.1').create({ provider: 'minimax' })).status).toBe(201)
  expect((await host('nuphos-cli/0.37.4').create({ provider: 'minimax' })).status).toBe(201)
  // GitHub Copilot came after the releases below.
  expect((await host('nuphos-desktop/0.178.0').create({ provider: 'copilot' })).status).toBe(409)
  expect((await host('nuphos-cli/0.41.4').create({ provider: 'copilot' })).status).toBe(409)
  expect((await host('nuphos-desktop/0.178.1').create({ provider: 'copilot' })).status).toBe(201)
  expect((await host('nuphos-cli/0.41.5').create({ provider: 'copilot' })).status).toBe(201)
  // Oh My Pi came after the releases below.
  const omp = await host('nuphos-desktop/0.181.4').create({ provider: 'omp' })

  expect(omp.status).toBe(409)
  expect(await omp.json()).toEqual({
    error: 'Nuphos on this computer is too old to add Oh My Pi. Update it there, then try again.',
  })
  expect((await host('nuphos-cli/0.41.13').create({ provider: 'omp' })).status).toBe(409)
  expect((await host('nuphos-desktop/0.181.5').create({ provider: 'omp' })).status).toBe(201)
  expect((await host('nuphos-cli/0.41.14').create({ provider: 'omp' })).status).toBe(201)
  // The custom agent is set on the computer by its owner, so no one can add it from here.
  expect((await host('nuphos-desktop/0.200.0').create({ provider: 'custom' })).status).toBe(400)
  // Antigravity's several accounts came after these: an older host refuses every create.
  const agy = await host('nuphos-desktop/0.157.0').create({ provider: 'antigravity' })

  expect(agy.status).toBe(409)
  expect(await agy.json()).toEqual({
    error:
      'Nuphos on this computer is too old to add Antigravity. Update it there, then try again.',
  })
  expect((await host('nuphos-cli/0.37.2').create({ provider: 'antigravity' })).status).toBe(409)
  expect((await host('nuphos-desktop/0.157.1').create({ provider: 'antigravity' })).status).toBe(
    201,
  )
  expect((await host('nuphos-cli/0.37.3').create({ provider: 'antigravity' })).status).toBe(201)
})

test('the computer lists its Vault tokens, and its agents sign in with one by reference', async () => {
  const { tokens, useToken, calls } = app()

  expect(await (await tokens()).json()).toEqual({
    vaults: ['owner'],
    tokens: [{ owner: 'owner', ownerName: 'Owner', item: 'claude' }],
  })
  expect(await (await tokens(`&agent=${id}`)).json()).toMatchObject({
    current: { owner: 'owner', item: 'claude' },
  })
  expect((await useToken(id, { owner: 'owner', item: 'claude' })).status).toBe(204)
  expect((await useToken(id, null)).status).toBe(204)
  expect((await useToken('', { owner: 'owner', item: 'claude' })).status).toBe(204)
  expect(calls).toMatchObject([
    { instanceId: id, token: { owner: 'owner', item: 'claude' } },
    { instanceId: id, token: null },
    { instanceId: undefined, token: { owner: 'owner', item: 'claude' } },
  ])
  // An agent is named by its id alone, and names are only what the computer listed.
  expect((await useToken('claude-code', null)).status).toBe(404)
  expect((await useToken(id, { owner: 'owner', item: '../x' })).status).toBe(400)
  expect(calls).toHaveLength(3)
})

test('without access a computer neither lists its Vault tokens nor signs an agent in', async () => {
  const { tokens, useToken, calls } = app({
    requireAccess: async (_actorId, _teamId, _deviceId, level) => {
      throw Object.assign(new Error(`No ${level} access`), { status: 403 })
    },
  })

  expect((await tokens()).status).toBe(403)
  expect((await useToken(id, { owner: 'owner', item: 'claude' })).status).toBe(403)
  expect((await useToken('', { owner: 'owner', item: 'claude' })).status).toBe(403)
  expect(calls).toEqual([])
})

test('a computer that cannot add agents has no Vault token shared with its agents', async () => {
  const { tokens, calls } = app({
    getPresence: async () => ({ conn: 'c1', seenAt: Date.now(), status: { agents: {} } }),
  })
  const response = await tokens(`&agent=${id}`)

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ vaults: [], tokens: [] })
  expect(calls).toEqual([])
})

const program = { command: '/opt/agent', args: ['--acp'], env: { MY_KEY: 'secret-value' } }
const allowingCustom: Partial<DeviceAgentRouteDeps> = {
  getPresence: async () => ({
    conn: 'c1',
    seenAt: Date.now(),
    status: { agents: {}, agentInstances: true, customAgentRemote: true },
  }),
}

test('the owner adds a Custom ACP to a computer that allows it, and is told nothing of it', async () => {
  const asked: unknown[] = []
  const { putCustom, calls } = app({
    ...allowingCustom,
    requireAccess: async (...args) => {
      asked.push(args.at(-1))

      return device
    },
  })
  const response = await putCustom({ ...program, label: 'My agent' })
  const text = await response.text()

  expect(response.status).toBe(201)
  expect(JSON.parse(text)).toEqual({ provider: 'custom', runtimeId: 'local_owner_box_custom' })
  expect(text).not.toContain('secret-value')
  // Use of a shared computer is not enough: the program runs as its owner.
  expect(asked).toEqual(['owner'])
  expect(calls).toEqual([
    { target: expect.objectContaining({ userId: 'owner', deviceId: 'box' }), custom: program },
    { named: ['owner', 'box', 'My agent'] },
  ])
})

test('a Custom ACP never reaches a computer whose owner has not allowed it there', async () => {
  const { putCustom, calls } = app()

  expect((await putCustom(program)).status).toBe(409)
  expect(calls).toEqual([])
})

test('a Custom ACP never reaches a computer without owner access, nor in a malformed or long request', async () => {
  const denied = app({
    ...allowingCustom,
    requireAccess: async () => {
      throw Object.assign(new Error('Device not found'), { status: 404 })
    },
  })

  expect((await denied.putCustom(program)).status).toBe(404)
  expect(denied.calls).toEqual([])
  const { putCustom, calls } = app(allowingCustom)

  for (const bad of [
    { command: ' ' },
    { command: '/opt/agent', args: 'x' },
    { command: '/opt/agent', env: { KEY: 1 } },
    { command: '/opt/agent', args: ['x'.repeat(16_000)] },
  ])
    expect((await putCustom(bad)).status).toBe(400)
  expect(calls).toEqual([])
})
