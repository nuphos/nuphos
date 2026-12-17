import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { createDeviceShareRoutes } from './routes-devices-share'

import type { DeviceShareRouteDependencies } from './routes-devices-share'
import type { AgentDevice } from '@/lib/agent/devices/store'
import type { NuphosTeamRole } from '@/lib/identity/types'
import type { AuthVariables } from '@/middleware/auth'

const TEAM = '69e989027ab63e8d6a0ffcb6'
const computer = (extra: Partial<AgentDevice> = {}): AgentDevice => ({
  userId: 'owner',
  deviceId: 'mac',
  label: 'Mac',
  platform: 'darwin',
  allowLocalExec: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
})

function app(options: { device?: AgentDevice; userId?: string; role?: NuphosTeamRole } = {}) {
  const device = options.device ?? computer()
  const calls: {
    set?: { everyone: boolean; userIds: string[] }
    managers?: string[]
    revoked?: string[]
    untrusted?: string[]
  }[] = []
  const deps: DeviceShareRouteDependencies = {
    access: {
      getDevice: async (userId) => (userId === device.userId ? device : null),
      listDevices: async () => [device],
      listBoxes: async () => (device.box ? [device] : []),
      listGranted: () => Promise.resolve(device.access ? [device] : []),
      findGranted: () => Promise.resolve(device.access && !device.box ? [device] : []),
      role: async () => options.role ?? 'EDITOR',
    },
    isMember: async () => true,
    teamMembers: async () => [{ id: 'owner' }, { id: 'mate' }, { id: 'other' }],
    setUse: async (_owner, _device, _team, use, _by, managers) => {
      calls.push(managers ? { set: use, managers } : { set: use })

      return true
    },
    revokeStreams: async (_devices, actorIds) => {
      calls.push({ revoked: actorIds })
    },
    listTrusts: async () => [
      {
        _id: 't1',
        ownerId: 'owner',
        deviceId: 'mac',
        teamId: TEAM,
        actorId: 'mate',
        expiresAt: new Date('2026-10-30T12:00:00Z'),
        createdAt: new Date(0),
      },
      {
        _id: 't2',
        ownerId: 'owner',
        deviceId: 'mac',
        teamId: TEAM,
        actorId: 'other',
        createdAt: new Date(0),
      },
    ],
    dropTrusts: async (_owner, _device, _team, actorIds) => {
      calls.push({ untrusted: actorIds })
    },
  }
  const server = new Hono<{ Variables: AuthVariables }>()

  server.use('*', async (c, next) => {
    c.set('userId', options.userId ?? 'owner')
    await next()
  })
  server.onError((error, c) =>
    c.json(
      { error: 'code' in error ? error.code : error.message },
      'status' in error ? (error.status as 400) : 500,
    ),
  )
  server.route('/', createDeviceShareRoutes(deps))
  const put = (body: unknown) =>
    server.request(`/devices/mac/share?teamId=${TEAM}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  return { server, put, calls }
}

test('an owner shares with chosen teammates; the rest lose their streams', async () => {
  const { put, calls } = app()
  const response = await put({ level: 'approve', everyone: false, userIds: ['mate', 'owner'] })

  expect(response.status).toBe(200)
  // The owner is never in their own list; only members are kept, and any level means use.
  expect(calls[0]?.set).toEqual({ everyone: false, userIds: ['mate'] })
  expect(calls[1]?.revoked).toEqual(['other'])
  expect(calls[2]?.untrusted).toEqual(['other'])
})

test('turning sharing off empties the list and revokes everyone', async () => {
  const { put, calls } = app()
  const response = await put({ level: 'off', everyone: true, userIds: [] })

  expect(response.status).toBe(200)
  expect(calls[0]?.set).toEqual({ everyone: false, userIds: [] })
  expect(calls[1]?.revoked).toEqual(['mate', 'other'])
})

test('nothing caps sharing: any level is use, and the answer says full', async () => {
  const response = await app().put({ level: 'full', everyone: true, userIds: [] })

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    share: { level: 'full', everyone: true, userIds: [] },
    ceiling: 'full',
    managerIds: [],
  })
})

test('managers a release before #7535 names are shared with, and kept to show them so', async () => {
  const { put, calls } = app()
  const response = await put({
    level: 'full',
    everyone: false,
    userIds: ['other'],
    managerIds: ['mate', 'owner', 'stranger'],
  })

  expect(response.status).toBe(200)
  // Only the team's other members, each once. They use it like the rest; that release goes on
  // showing the one it named as managing it.
  expect(calls[0]).toEqual({
    set: { everyone: false, userIds: ['other', 'mate'] },
    managers: ['mate'],
  })
  expect(calls[1]?.revoked).toBeUndefined()
  expect(await response.json()).toEqual({
    share: { level: 'full', everyone: false, userIds: ['other', 'mate'] },
    ceiling: 'full',
    managerIds: ['mate'],
  })
})

test('a save that names no managers keeps the former ones it still shares with', async () => {
  const { put } = app({
    device: computer({
      access: [{ teamId: TEAM, everyone: false, userIds: ['mate'], managerIds: ['mate'] }],
    }),
  })
  const response = await put({ level: 'full', everyone: false, userIds: ['mate', 'other'] })

  expect(((await response.json()) as { managerIds: string[] }).managerIds).toEqual(['mate'])
})

// A teammate a release before #7535 let manage the computer.
const managedByMate = () =>
  computer({
    access: [{ teamId: TEAM, everyone: false, userIds: [], managerIds: ['mate'] }],
  })

test('a former manager left off the list loses the computer like anyone else', async () => {
  const { put, calls } = app({ device: managedByMate() })

  await put({ level: 'full', everyone: false, userIds: ['other'] })
  expect(calls[0]).toEqual({ set: { everyone: false, userIds: ['other'] } })
  expect(calls[1]?.revoked).toEqual(['mate'])
  expect(calls[2]?.untrusted).toEqual(['mate'])
})

test('only the owner shares: anyone it is shared with is told why, and nothing is saved', async () => {
  for (const device of [
    managedByMate(),
    computer({ access: [{ teamId: TEAM, everyone: true, userIds: [], managerIds: [] }] }),
  ]) {
    const mate = app({ device, userId: 'mate' })
    const response = await mate.put({ level: 'full', everyone: true, userIds: [] })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'owner_only' })
    expect(mate.calls).toEqual([])
  }
})

test('whoever it is shared with reads who else uses it, former managers included', async () => {
  const { server } = app({ device: managedByMate(), userId: 'mate' })
  const response = await server.request(`/devices/mac/share?teamId=${TEAM}`)

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    share: { level: 'full', everyone: false, userIds: ['mate'] },
    ceiling: 'full',
    managerIds: ['mate'],
  })
})

test('a machine Nuphos made is shared the same way, in its own team only', async () => {
  const made = computer({ box: { provider: 'instabox', teamId: TEAM } })
  const { put, calls } = app({ device: made })

  expect((await put({ level: 'full', everyone: false, userIds: ['mate'] })).status).toBe(200)
  expect(calls[0]).toEqual({ set: { everyone: false, userIds: ['mate'] } })
  expect(calls[1]?.revoked).toEqual(['other'])
  const elsewhere = app({ device: { ...made, box: { provider: 'instabox', teamId: 'other' } } })

  expect((await elsewhere.put({ level: 'full', everyone: true, userIds: [] })).status).toBe(404)
})

test('a machine passed on to a new owner is theirs to share, and they stay off its list', async () => {
  // Its creator left; the machine still runs under their id, owned by whom it passed to.
  const passed = computer({
    userId: 'left',
    box: { provider: 'instabox', teamId: TEAM, createdBy: 'owner' },
  })
  const { put, calls } = app({ device: passed })

  expect((await put({ level: 'full', everyone: false, userIds: ['owner', 'mate'] })).status).toBe(
    200,
  )
  expect(calls[0]?.set).toEqual({ everyone: false, userIds: ['mate'] })
  expect(calls[1]?.revoked).toEqual(['other'])
})

test('using a machine Nuphos made, or administering its team, does not share it', async () => {
  const made = computer({
    box: { provider: 'instabox', teamId: TEAM },
    access: [{ teamId: TEAM, everyone: false, userIds: ['mate'], managerIds: [] }],
  })
  const user = app({ device: made, userId: 'mate' })
  const admin = app({ device: made, userId: 'other', role: 'ADMINISTRATOR' })
  const body = { level: 'full', everyone: true, userIds: [] }

  expect((await user.put(body)).status).toBe(403)
  expect((await admin.put(body)).status).toBe(404)
  expect([...user.calls, ...admin.calls]).toEqual([])
})

test('someone else’s computer cannot be shared this way', async () => {
  const someoneElse = app({ userId: 'mate' })

  expect((await someoneElse.put({ level: 'approve', everyone: true, userIds: [] })).status).toBe(
    404,
  )
})

test('reads the current use list as a share', async () => {
  const { server } = app({
    device: computer({
      access: [{ teamId: TEAM, everyone: false, userIds: ['mate'], managerIds: [] }],
    }),
  })
  const response = await server.request(`/devices/mac/share?teamId=${TEAM}`)

  expect(await response.json()).toEqual({
    share: { level: 'full', everyone: false, userIds: ['mate'] },
    ceiling: 'full',
    managerIds: [],
  })
})

test('the owner lists who they trust and takes it back', async () => {
  const { server, calls } = app()
  const listed = await server.request(`/devices/mac/share-trusts?teamId=${TEAM}`)

  expect(await listed.json()).toEqual({
    trusts: [
      { actorId: 'mate', expiresAt: '2026-10-30T12:00:00.000Z' },
      { actorId: 'other', expiresAt: null },
    ],
  })

  const dropped = await server.request(`/devices/mac/share-trusts/mate?teamId=${TEAM}`, {
    method: 'DELETE',
  })

  expect(dropped.status).toBe(200)
  expect(calls).toEqual([{ untrusted: ['mate'] }])
})

test('only the owner of the computer sees or changes its trusts', async () => {
  const { server } = app({ userId: 'mate' })

  expect((await server.request(`/devices/mac/share-trusts?teamId=${TEAM}`)).status).toBe(404)
  expect(
    (await server.request(`/devices/mac/share-trusts/other?teamId=${TEAM}`, { method: 'DELETE' }))
      .status,
  ).toBe(404)
})

test('teammates who lose the share lose the trust too', async () => {
  const { server, calls } = app()

  await server.request(`/devices/mac/share?teamId=${TEAM}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ level: 'approve', everyone: false, userIds: ['mate'] }),
  })
  expect(calls).toContainEqual({ untrusted: ['other'] })
})

test('retired share approval list routes answer empty for older desktops', async () => {
  const { server, calls } = app()
  const get = async (path: string) => {
    const response = await server.request(path)

    return [response.status, await response.json()]
  }

  expect(await get(`/devices/share-approvals?teamId=${TEAM}`)).toEqual([200, { approvals: [] }])
  expect(await get('/devices/share-approvals/mine?sessionId=s1')).toEqual([200, { status: null }])
  // The decision route stays retired.
  expect((await server.request('/devices/share-approvals/known', { method: 'POST' })).status).toBe(
    404,
  )
  expect(calls).toEqual([])
})
