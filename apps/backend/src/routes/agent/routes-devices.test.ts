import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { forgetDeviceShares } from '@/lib/agent/devices/local-share-revoke'
import { AppError, errorHandler } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { createAgentDeviceRoutes } from '@/routes/agent/routes-devices'
import { nextBoxLabel } from '@/routes/agent/routes-devices-box'

import type { DeviceExecAuditEntry } from '@/lib/agent/devices/audit'
import type { AgentDevice, AgentDeviceRegistration, DeviceGrant } from '@/lib/agent/devices/store'
import type { NuphosTeamRole } from '@/lib/identity/types'
import type { AuthVariables } from '@/middleware/auth'
import type { AgentDeviceRouteDependencies } from '@/routes/agent/routes-devices'

let upserted: { userId: string; device: AgentDeviceRegistration }[]
let devices: Record<string, AgentDevice>
let auditEntries: DeviceExecAuditEntry[]
let auditQueries: {
  ownerUserId: string
  deviceId: string
  limit: number
  cursor?: string
  includeUnfinished?: boolean
  sharedWith?: { userId: string; teamId: string }
}[]
let issued: { userId: string; options: { label?: string; expiresInSec?: number } }[]
let credentials: Set<string>
let disconnected: string[]
let stoppedTurns: string[]
let role: NuphosTeamRole | null
let revoked: { deviceIds: string[]; actorIds: string[] }[]
let metricsReads: string[]
let onlineNow = false
let disconnectFails = false
const members = [
  { id: 'user-1', role: 'ADMINISTRATOR' },
  { id: 'alice', role: 'EDITOR' },
  { id: 'bob', role: 'EDITOR' },
]

function key(userId: string, deviceId: string): string {
  return `${userId}:${deviceId}`
}

type ShareRow = Record<string, unknown>
/** What each share collection holds, by collection name. */
const shareTables: Record<string, ShareRow[]> = {
  agent_device_share_trusts: [],
}

/** Serves the two collections a delete forgets share state in; nothing else in
 *  this suite reads the database. */
useDb({
  db: () => ({
    collection: (name: string) => {
      const rows = shareTables[name]

      if (!rows) return {}

      return {
        deleteMany: async (filter: ShareRow) => {
          const kept = rows.filter((row) =>
            Object.entries(filter).some(([field, value]) => row[field] !== value),
          )
          const deletedCount = rows.length - kept.length

          rows.length = 0
          rows.push(...kept)

          return { deletedCount }
        },
      }
    },
  }),
})

type BoxDeps = NonNullable<AgentDeviceRouteDependencies['box']>

function buildApp(box: BoxDeps | null = null) {
  const app = new Hono<{ Variables: AuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('userId', 'user-1')
    await next()
  })
  app.route(
    '/agent',
    createAgentDeviceRoutes({
      access: {
        getDevice: async (owner, id) => devices[key(owner, id)] ?? null,
        listDevices: async (owner) => Object.values(devices).filter((d) => d.userId === owner),
        listBoxes: async (team) => Object.values(devices).filter((d) => d.box?.teamId === team),
        listGranted: () => Promise.resolve([]),
        findGranted: async (team, id) =>
          Object.values(devices).filter(
            (d) => !d.box && d.deviceId === id && d.access?.some((g) => g.teamId === team),
          ),
        role: async (_actor, team) => (team === 'team-1' ? role : null),
      },
      setTeamUse: async (userId, deviceId, teamId, use) => {
        const device = devices[key(userId, deviceId)]

        // Like the store, a write folds any managers kept from before #7535 away.
        if (device) device.access = [{ teamId, ...use, managerIds: [] }]

        return Boolean(device)
      },
      readMetrics: async (owner, deviceId, demand) => {
        metricsReads.push(`${owner}:${deviceId}:${String(demand)}`)

        return { metrics: null, metricsStatus: 'waiting', metricsReceivedAt: null }
      },
      teamMembers: async (team) => (team === 'team-1' ? members : []),
      revokeStreams: async (targets, actorIds) => {
        revoked.push({ deviceIds: targets.map((d) => d.deviceId), actorIds })
      },
      upsertAgentDevice: async (userId, device) => {
        upserted.push({ userId, device })
        devices[key(userId, device.deviceId)] = {
          userId,
          ...device,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      },
      getAgentDevice: async (userId, deviceId) => devices[key(userId, deviceId)] ?? null,
      listDevices: async (userId) => Object.values(devices).filter((d) => d.userId === userId),
      isOnline: async () => onlineNow,
      stopDeviceTurns: async (userId, deviceId) => {
        // Recorded only while the computer is still registered: afterwards it accepts no one.
        if (devices[key(userId, deviceId)]) stoppedTurns.push(key(userId, deviceId))
      },
      deleteDevice: async (userId, deviceId) => delete devices[key(userId, deviceId)],
      forgetDeviceShares,
      forgetOwnSignIn: async (userId, deviceId, provider) => {
        const device = devices[key(userId, deviceId)]

        if (!device || device.box) return false
        device.signIns = device.signIns?.filter((entry) => entry.agent !== provider)

        return true
      },
      renameDevice: async (userId, deviceId, label) => {
        const device = devices[key(userId, deviceId)]

        if (device) device.label = label

        return device !== undefined
      },
      publicUrl: () => 'https://nuphos.example',
      box,
      listDeviceExecAudit: async (ownerUserId, deviceId, options) => {
        auditQueries.push({ ownerUserId, deviceId, ...options })
        const entries = auditEntries.filter(
          (entry) =>
            entry.ownerUserId === ownerUserId &&
            entry.deviceId === deviceId &&
            (options.includeUnfinished || entry.outcome !== 'unknown'),
        )

        return {
          entries: entries.slice(0, options.limit),
          nextCursor:
            entries.length > options.limit
              ? (entries[options.limit - 1]?.requestedAt.toISOString() ?? null)
              : null,
        }
      },
      conversationTitlesFor: async (sessionIds) =>
        new Map(sessionIds.map((id) => [id, `Title ${id}`])),
      ownComputer: async ({ userId, deviceId, managesBox }, viewer) =>
        onlineNow && (userId === viewer || managesBox)
          ? {
              desktopRuntimeId: `local_${userId}_${deviceId}`,
              app: { version: '0.120.0', update: { version: '0.121.0', ready: true } },
            }
          : {},
      boxDesktops: async (owner, deviceId, viewer, team) => [
        { display: 2, sessionId: `${owner}:${deviceId}:${viewer}:${String(team)}`, title: 'Fix' },
      ],
      issueJoinToken: async (userId, options) => {
        issued.push({ userId, options })

        return { token: 'nbj_test', expiresAt: new Date('2026-10-14T12:15:00Z') }
      },
      revokeCredential: async (userId, deviceId) => credentials.delete(key(userId, deviceId)),
      disconnect: async (userId, deviceId) => {
        if (disconnectFails) throw new Error('tunnel bus down')
        disconnected.push(key(userId, deviceId))
      },
    }),
  )
  app.onError(errorHandler)

  return app
}

beforeEach(() => {
  role = 'ADMINISTRATOR'
  upserted = []
  devices = {}
  auditEntries = []
  auditQueries = []
  issued = []
  credentials = new Set()
  disconnected = []
  stoppedTurns = []
  revoked = []
  metricsReads = []
  onlineNow = false
  disconnectFails = false
  shareTables.agent_device_share_trusts = []
})

function auditEntry(overrides: Partial<DeviceExecAuditEntry>): DeviceExecAuditEntry {
  return {
    ownerUserId: 'user-1',
    deviceId: 'd1',
    actorUserId: 'user-1',
    conversationOwnerUserId: 'user-1',
    origin: 'user',
    teamId: 'team-1',
    sessionId: 's1',
    command: 'ls',
    commandRedacted: false,
    requestedAt: new Date('2026-09-01T00:00:00Z'),
    dispatchedAt: new Date('2026-09-01T00:00:00Z'),
    finishedAt: new Date('2026-09-01T00:00:01Z'),
    durationMs: 1000,
    outcome: 'ok',
    exitCode: 0,
    ...overrides,
  }
}

function registerDevice(userId: string, deviceId: string) {
  devices[key(userId, deviceId)] = {
    userId,
    deviceId,
    label: 'MacBook',
    platform: 'darwin',
    allowLocalExec: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

describe('agent device routes', () => {
  test('DELETE /agent/devices/:id removes a computer of the caller only, online or not', async () => {
    const remove = (deviceId: string) =>
      buildApp().request(`/agent/devices/${deviceId}?teamId=team-1`, { method: 'DELETE' })

    registerDevice('user-1', 'gone')
    registerDevice('user-1', 'live')
    registerDevice('user-1', 'b1')
    devices[key('user-1', 'b1')]!.box = { provider: 'instabox', teamId: 'team-1' }
    registerDevice('someone-else', 'theirs')

    expect((await remove('gone')).status).toBe(200)
    expect(devices[key('user-1', 'gone')]).toBeUndefined()
    expect(disconnected).toEqual([key('user-1', 'gone')])
    // A machine Nuphos made needs its provider to go.
    expect((await remove('b1')).status).toBe(503)
    expect((await remove('theirs')).status).toBe(404)
    credentials.add(key('user-1', 'live'))

    // Online, its credential goes and its open connection closes, so it cannot come back unasked.
    expect((await remove('live')).status).toBe(200)
    expect(credentials.has(key('user-1', 'live'))).toBe(false)
    expect(disconnected).toEqual([key('user-1', 'gone'), key('user-1', 'live')])
    expect(new Set(Object.keys(devices))).toEqual(
      new Set([key('user-1', 'b1'), key('someone-else', 'theirs')]),
    )
  })

  test('a CLI sign-in on its own computer replaces whoever signed its default agent in', async () => {
    const forget = (deviceId: string, provider = 'claude-code') =>
      buildApp().request(`/agent/devices/${deviceId}/agents/${provider}/sign-in`, {
        method: 'DELETE',
      })
    const at = new Date('2026-11-13T00:00:00Z')

    registerDevice('user-1', 'mac')
    devices[key('user-1', 'mac')]!.signIns = [
      { agent: 'claude-code', userId: 'manager', teamId: 'team-1', at, endedAt: at },
      { agent: 'codex', userId: 'manager', teamId: 'team-1', at },
    ]
    registerDevice('user-1', 'b1')
    devices[key('user-1', 'b1')]!.box = { provider: 'instabox', teamId: 'team-1' }
    registerDevice('someone-else', 'theirs')

    expect((await forget('mac')).status).toBe(204)
    expect(devices[key('user-1', 'mac')]!.signIns).toEqual([
      { agent: 'codex', userId: 'manager', teamId: 'team-1', at },
    ])
    // Only its owner's own computer, and only the agents its CLI login signs in.
    expect((await forget('b1')).status).toBe(404)
    expect((await forget('theirs')).status).toBe(404)
    expect((await forget('mac', 'opencode')).status).toBe(400)
  })

  test('DELETE /agent/devices/:id stops the turns on a computer before removing it', async () => {
    registerDevice('user-1', 'live')

    await buildApp().request('/agent/devices/live?teamId=team-1', { method: 'DELETE' })

    expect(stoppedTurns).toEqual([key('user-1', 'live')])
  })

  test('DELETE /agent/devices/:id still removes a computer it could not disconnect', async () => {
    registerDevice('user-1', 'live')
    disconnectFails = true

    expect(
      (await buildApp().request('/agent/devices/live?teamId=team-1', { method: 'DELETE' })).status,
    ).toBe(200)
    expect(devices[key('user-1', 'live')]).toBeUndefined()
  })

  test('DELETE /agent/devices/:id drops trusts before a computer registers again', async () => {
    const app = buildApp()
    const remove = (deviceId: string) =>
      app.request(`/agent/devices/${deviceId}?teamId=team-1`, { method: 'DELETE' })

    shareTables.agent_device_share_trusts = [
      { ownerId: 'user-1', deviceId: 'gone', teamId: 'team-1', actorId: 'alice' },
      { ownerId: 'user-1', deviceId: 'live', teamId: 'team-1', actorId: 'alice' },
    ]
    registerDevice('user-1', 'gone')
    registerDevice('user-1', 'live')
    registerDevice('someone-else', 'theirs')

    // Another person's computer is not the caller's to delete, and keeps its rows.
    expect((await remove('theirs')).status).toBe(404)
    expect((await remove('gone')).status).toBe(200)
    expect(shareTables.agent_device_share_trusts).toEqual([
      { ownerId: 'user-1', deviceId: 'live', teamId: 'team-1', actorId: 'alice' },
    ])
    // Nuphos there registers the machine again under the id it keeps, and its
    // owner's trusts are not waiting for it when it does.
    const again = await app.request('/agent/devices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'gone',
        label: 'MacBook',
        platform: 'darwin',
        allowLocalExec: true,
      }),
    })

    expect(again.status).toBe(200)
    expect(devices[key('user-1', 'gone')]).toBeDefined()
    expect(shareTables.agent_device_share_trusts).toHaveLength(1)
  })

  test('PUT /agent/devices upserts for the signed-in user', async () => {
    const app = buildApp()
    const response = await app.request('/agent/devices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'd1',
        label: 'MacBook',
        platform: 'darwin',
        allowLocalExec: true,
      }),
    })

    expect(response.status).toBe(200)
    expect(upserted).toEqual([
      {
        userId: 'user-1',
        device: { deviceId: 'd1', label: 'MacBook', platform: 'darwin', allowLocalExec: true },
      },
    ])
  })

  test('PUT /agent/devices rejects a malformed body', async () => {
    const app = buildApp()
    const response = await app.request('/agent/devices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: '', label: 'x', platform: 'darwin', allowLocalExec: true }),
    })

    expect(response.status).toBe(400)
    expect(upserted).toEqual([])
  })

  test('GET .../audit passes the before cursor through', async () => {
    registerDevice('user-1', 'd1')

    const app = buildApp()
    const response = await app.request(
      '/agent/devices/d1/audit?before=2026-09-01T00:00:00.000Z_65f000000000000000000001',
    )

    expect(response.status).toBe(200)
    expect(auditQueries).toEqual([
      {
        ownerUserId: 'user-1',
        deviceId: 'd1',
        limit: 20,
        cursor: '2026-09-01T00:00:00.000Z_65f000000000000000000001',
      },
    ])
  })

  test('GET .../audit returns unfinished operations without inventing completion timestamps', async () => {
    registerDevice('user-1', 'd1')
    auditEntries = [auditEntry({ outcome: 'unknown', finishedAt: null, durationMs: null })]
    const response = await buildApp().request('/agent/devices/d1/audit?includeUnfinished=true')

    expect(response.status).toBe(200)
    const body = (await response.json()) as { entries: Record<string, unknown>[] }

    expect(body.entries[0]).toMatchObject({
      outcome: 'unknown',
      finishedAt: null,
      durationMs: null,
    })
  })

  test('GET .../audit keeps unfinished records out of legacy client responses', async () => {
    registerDevice('user-1', 'd1')
    auditEntries = [auditEntry({ outcome: 'unknown', finishedAt: null, durationMs: null })]
    const response = await buildApp().request('/agent/devices/d1/audit')

    expect(response.status).toBe(200)
    const body = (await response.json()) as { entries: unknown[] }

    expect(body.entries).toEqual([])
  })

  test('GET .../audit rejects an undecodable cursor instead of restarting at page one', async () => {
    registerDevice('user-1', 'd1')

    const app = buildApp()
    const response = await app.request('/agent/devices/d1/audit?before=2026-09-01T00:00:00.000Z')

    expect(response.status).toBe(400)
    expect(auditQueries).toEqual([])
  })

  test('GET .../audit shows one it is shared with only what ran for them in this team', async () => {
    devices[key('user-2', 'b2')] = boxDevice('user-2', 'b2')
    const response = await buildApp(fakeBox([])).request('/agent/devices/b2/audit?teamId=team-1')

    expect(response.status).toBe(200)
    expect(auditQueries).toEqual([
      {
        ownerUserId: 'user-2',
        deviceId: 'b2',
        limit: 20,
        sharedWith: { userId: 'user-1', teamId: 'team-1' },
      },
    ])
  })

  test('GET .../audit 404s for a device the caller does not own', async () => {
    registerDevice('user-2', 'd1')
    auditEntries = [auditEntry({ ownerUserId: 'user-2' })]

    const app = buildApp()
    const response = await app.request('/agent/devices/d1/audit')

    expect(response.status).toBe(404)
    expect(auditQueries).toEqual([])
  })

  test('POST /devices/join-tokens issues a token for the caller with a 15 minute default', async () => {
    const response = await buildApp().request('/agent/devices/join-tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'build box' }),
    })

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({
      token: 'nbj_test',
      expiresAt: '2026-10-14T12:15:00.000Z',
      apiUrl: 'https://nuphos.example',
    })
    expect(issued).toEqual([
      { userId: 'user-1', options: { label: 'build box', expiresInSec: 900 } },
    ])
  })

  test('POST /devices/join-tokens caps the lifetime at a day', async () => {
    const response = await buildApp().request('/agent/devices/join-tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expiresInSec: 86_401 }),
    })

    expect(response.status).toBe(400)
    expect(issued).toEqual([])
  })

  test('DELETE .../credential revokes the caller own device and drops its tunnel', async () => {
    registerDevice('user-1', 'd1')
    credentials.add(key('user-1', 'd1'))
    const response = await buildApp().request('/agent/devices/d1/credential', { method: 'DELETE' })

    expect(response.status).toBe(200)
    expect(disconnected).toEqual([key('user-1', 'd1')])
  })

  test('DELETE .../credential 404s without touching another user tunnel', async () => {
    credentials.add(key('user-2', 'd1'))
    const response = await buildApp().request('/agent/devices/d1/credential', { method: 'DELETE' })

    expect(response.status).toBe(404)
    expect(disconnected).toEqual([])
    expect(credentials.has(key('user-2', 'd1'))).toBe(true)
  })

  /** A cloud computer in team-1; by default user-1 uses it as a manager kept from before #7535. */
  function boxDevice(userId: string, deviceId: string, grant: Partial<DeviceGrant> = {}) {
    return {
      userId,
      deviceId,
      label: 'Box',
      platform: 'linux',
      allowLocalExec: true,
      box: { provider: 'instabox' as const, sandboxId: `m_${deviceId}`, teamId: 'team-1' },
      access: [
        {
          teamId: 'team-1',
          everyone: false,
          userIds: [] as string[],
          managerIds: userId === 'user-1' ? [] : ['user-1'],
          ...grant,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    }
  }

  let machineState: 'running' | 'paused' = 'paused'

  function fakeBox(calls: string[]): BoxDeps {
    return {
      create: async (userId, teamId, label, options) => {
        calls.push(`create ${teamId} ${label}`)
        const device = boxDevice(userId, 'b1')

        devices[key(userId, 'b1')] = {
          ...device,
          label,
          access: [{ teamId, everyone: false, userIds: [], managerIds: [], ...options?.shared }],
        }

        return devices[key(userId, 'b1')]!
      },
      pause: async (userId, deviceId) => {
        calls.push(`pause ${deviceId}`)
        machineState = 'paused'

        return boxDevice(userId, deviceId)
      },
      resume: async (userId, deviceId) => {
        calls.push(`resume ${deviceId}`)
        machineState = 'running'

        return boxDevice(userId, deviceId)
      },
      delete: async (userId, deviceId) => {
        calls.push(`delete ${deviceId}`)
        delete devices[key(userId, deviceId)]

        return true
      },
      heal: (_userId, deviceId) => {
        calls.push(`heal ${deviceId}`)
      },
      available: () => true,
      state: async (device, online) =>
        !device.box?.sandboxId ? 'creating' : online ? 'running' : machineState,
      // instabox paused `evicted` on its own, its host out of memory.
      pausedBy: async (device) => (device.deviceId === 'evicted' ? 'memory_pressure' : undefined),
    }
  }

  test('a Box instabox paused on its own says why; one its owner paused does not', async () => {
    machineState = 'paused'
    devices[key('user-1', 'evicted')] = boxDevice('user-1', 'evicted')
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const body = (await (
      await buildApp(fakeBox([])).request('/agent/devices?teamId=team-1')
    ).json()) as { devices: { deviceId: string; box?: Record<string, unknown> }[] }
    const boxOf = (id: string) => body.devices.find((device) => device.deviceId === id)?.box

    expect(boxOf('evicted')).toMatchObject({ state: 'paused', pausedBy: 'memory_pressure' })
    expect(boxOf('b1')).toMatchObject({ state: 'paused' })
    expect(boxOf('b1')).not.toHaveProperty('pausedBy')
  })

  test('PUT /agent/devices never rewrites a Box row, even for its creator', async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const response = await buildApp().request('/agent/devices', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'b1',
        label: 'x',
        platform: 'darwin',
        allowLocalExec: true,
      }),
    })

    expect(response.status).toBe(409)
    expect(upserted).toEqual([])
    expect(devices[key('user-1', 'b1')]?.platform).toBe('linux')
  })

  test('GET /devices lists the caller devices with their Box state and never the credential', async () => {
    devices[key('user-1', 'b1')] = {
      ...boxDevice('user-1', 'b1'),
      credentialHash: 'secret-hash',
    }
    devices[key('user-2', 'b2')] = boxDevice('user-2', 'b2')
    const response = await buildApp(fakeBox([])).request('/agent/devices?teamId=team-1')
    const body = (await response.json()) as {
      boxAvailable: boolean
      devices: Record<string, unknown>[]
    }

    expect(response.status).toBe(200)
    expect(body.boxAvailable).toBe(true)
    expect(body.devices).toHaveLength(2)
    expect(body.devices[0]).toMatchObject({
      deviceId: 'b1',
      online: false,
      access: 'owner',
      ownerUserId: 'user-1',
      box: { state: 'paused' },
    })
    // A manager is told so, and who owns it.
    expect(body.devices[1]).toMatchObject({ access: 'manage', ownerUserId: 'user-2' })
    expect(JSON.stringify(body)).not.toContain('secret-hash')
    const plain = (await (await buildApp().request('/agent/devices?teamId=team-1')).json()) as {
      boxAvailable: boolean
    }

    expect(plain.boxAvailable).toBe(false)
  })

  test('GET /devices tells who may delete each one: its owner, and an administrator any Box of the team', async () => {
    devices[key('user-1', 'own')] = boxDevice('user-1', 'own')
    devices[key('user-2', 'theirs')] = boxDevice('user-2', 'theirs')
    registerDevice('user-1', 'mac')
    const deletable = async () => {
      const response = await buildApp(fakeBox([])).request('/agent/devices?teamId=team-1')
      const body = (await response.json()) as {
        devices: { deviceId: string; canDelete: boolean }[]
      }

      return Object.fromEntries(body.devices.map((d) => [d.deviceId, d.canDelete]))
    }

    expect(await deletable()).toEqual({ own: true, theirs: true, mac: true })
    role = 'EDITOR'
    expect(await deletable()).toEqual({ own: true, theirs: false, mac: true })
  })

  test("GET /devices gives an online Box the viewer's session displays; an offline one none", async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const list = async () =>
      (await (await buildApp(fakeBox([])).request('/agent/devices?teamId=team-1')).json()) as {
        devices: { desktops?: unknown }[]
      }

    expect((await list()).devices[0]?.desktops).toBeUndefined()
    onlineNow = true
    expect((await list()).devices[0]?.desktops).toEqual([
      { display: 2, sessionId: 'user-1:b1:user-1:team-1', title: 'Fix' },
    ])
  })

  test("GET /devices offers a Box's desktop to everyone it is shared with", async () => {
    onlineNow = true
    // Teammates' Boxes: one shared with the caller as a manager before #7535, one by name.
    devices[key('user-2', 'managed')] = boxDevice('user-2', 'managed')
    devices[key('user-2', 'used')] = boxDevice('user-2', 'used', {
      userIds: ['user-1'],
      managerIds: [],
    })
    const body = (await (
      await buildApp(fakeBox([])).request('/agent/devices?teamId=team-1')
    ).json()) as {
      devices: { deviceId: string; desktopRuntimeId?: string }[]
    }
    const runtimeOf = (id: string) => body.devices.find((device) => device.deviceId === id)

    expect(runtimeOf('managed')?.desktopRuntimeId).toBe('local_user-2_managed')
    expect(runtimeOf('used')?.desktopRuntimeId).toBe('local_user-2_used')
  })

  test('GET /devices tells the viewer where their own computer opens its screen, and its update', async () => {
    registerDevice('user-1', 'mac')
    const list = async () =>
      (await (await buildApp().request('/agent/devices')).json()) as {
        devices: { desktopRuntimeId?: string; app?: unknown }[]
      }

    expect((await list()).devices[0]).not.toContainKeys(['desktopRuntimeId', 'app'])
    onlineNow = true
    expect((await list()).devices[0]).toMatchObject({
      desktopRuntimeId: 'local_user-1_mac',
      app: { version: '0.120.0', update: { version: '0.121.0', ready: true } },
    })
  })

  test('an unnamed Box counts up from the highest "Computer N" the caller has', () => {
    expect(nextBoxLabel([])).toBe('Computer 1')
    expect(nextBoxLabel(['Computer 3', 'Build box', 'Computer 1'])).toBe('Computer 4')
    expect(nextBoxLabel(['Computer 10'])).toBe('Computer 11')
  })

  test('PATCH /devices/:deviceId renames the caller device and only theirs', async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    devices[key('user-2', 'b2')] = boxDevice('user-2', 'b2')
    const app = buildApp(fakeBox([]))
    const renamed = await app.request('/agent/devices/b1?teamId=team-1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Build box' }),
    })

    expect(renamed.status).toBe(200)
    expect(devices[key('user-1', 'b1')]?.label).toBe('Build box')
    const other = await app.request('/agent/devices/b2?teamId=team-other', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Mine now' }),
    })

    expect(other.status).toBe(404)
    expect(devices[key('user-2', 'b2')]?.label).toBe('Box')
  })

  test('listing a running offline Box never heals or restarts its host', async () => {
    const calls: string[] = []

    machineState = 'running'
    devices[key('user-1', 'b1')] = { ...boxDevice('user-1', 'b1'), credentialHash: 'h' }
    devices[key('user-1', 'b3')] = boxDevice('user-1', 'b3')
    await buildApp(fakeBox(calls)).request('/agent/devices?teamId=team-1')
    // b3 never joined: nothing to restart there.
    expect(calls).toEqual([])
  })

  // Older clients create under `/devices/boxes`; both paths answer the same.
  for (const path of ['/agent/devices', '/agent/devices/boxes']) {
    test(`POST ${path} is 503 without the provider`, async () => {
      const response = await buildApp().request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })

      expect(response.status).toBe(503)
    })

    test(`POST ${path} needs a team the caller belongs to`, async () => {
      const calls: string[] = []
      const response = await buildApp(fakeBox(calls)).request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Build machine' }),
      })

      expect(response.status).toBe(400)
      expect(calls).toEqual([])
    })
  }

  test('Box pause, resume and delete go through the provider for the caller device', async () => {
    const calls: string[] = []
    const app = buildApp(fakeBox(calls))

    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    credentials.add(key('user-1', 'b1'))
    const paused = await app.request('/agent/devices/b1/box/pause?teamId=team-1', {
      method: 'POST',
    })

    expect(paused.status).toBe(200)
    expect(await paused.json()).toMatchObject({ deviceId: 'b1', box: { state: 'paused' } })
    const resumed = await app.request('/agent/devices/b1/box/resume?teamId=team-1', {
      method: 'POST',
    })

    expect(await resumed.json()).toMatchObject({ box: { state: 'running' } })
    const removed = await app.request('/agent/devices/b1?teamId=team-1', { method: 'DELETE' })

    expect(removed.status).toBe(200)
    expect(calls).toEqual(['pause b1', 'resume b1', 'delete b1'])
    expect(devices[key('user-1', 'b1')]).toBeUndefined()
  })

  test('the old desktop link of a Box says the computer is not connected', async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const response = await buildApp(fakeBox([])).request(
      '/agent/devices/b1/box/desktop?teamId=team-1',
      { method: 'POST' },
    )

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'box_state' } })
  })

  test('Pause and resume are also on the computer itself', async () => {
    const calls: string[] = []
    const app = buildApp(fakeBox(calls))
    const post = (path: string) =>
      app.request(`/agent/devices/${path}?teamId=team-1`, { method: 'POST' })

    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')

    expect(await (await post('b1/pause')).json()).toMatchObject({ box: { state: 'paused' } })
    expect(await (await post('b1/resume')).json()).toMatchObject({ box: { state: 'running' } })
    expect(calls).toEqual(['pause b1', 'resume b1'])
  })

  test('A computer Nuphos did not make is refused the same with or without the provider', async () => {
    const calls: string[] = []
    const { box: _box, access: _access, ...laptop } = boxDevice('user-1', 'laptop')

    devices[key('user-1', 'laptop')] = laptop

    for (const app of [buildApp(fakeBox(calls)), buildApp()])
      for (const path of ['pause', 'resume', 'box/pause', 'box/resume']) {
        const response = await app.request(`/agent/devices/laptop/${path}?teamId=team-1`, {
          method: 'POST',
        })

        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({ error: { code: 'not_pausable' } })
      }
    expect(calls).toEqual([])
  })

  test('DELETE deletes a Box whose machine instabox would not kill, and says it may still run', async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const box: BoxDeps = { ...fakeBox([]), delete: async () => false }
    const response = await buildApp(box).request('/agent/devices/b1/box?teamId=team-1', {
      method: 'DELETE',
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, machineLeft: true })
  })

  test('DELETE keeps a Box whose machine is still pausing, so a later delete finds it', async () => {
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1')
    const box: BoxDeps = {
      ...fakeBox([]),
      delete: () =>
        Promise.reject(
          new AppError(409, 'box_busy', 'The computer is still pausing. Try again in a minute.'),
        ),
    }
    const response = await buildApp(box).request('/agent/devices/b1/box?teamId=team-1', {
      method: 'DELETE',
    })

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'box_busy' } })
  })
  test('any administrator of the team deletes its Box, but not another team’s', async () => {
    devices[key('host-owner', 'b1')] = boxDevice('host-owner', 'b1', {
      userIds: [],
      managerIds: [],
    })
    const app = buildApp(fakeBox([]))

    role = 'EDITOR'
    expect(
      (await app.request('/agent/devices/b1/box?teamId=team-1', { method: 'DELETE' })).status,
    ).toBe(404)
    role = 'ADMINISTRATOR'
    expect(
      (await app.request('/agent/devices/b1/box?teamId=team-2', { method: 'DELETE' })).status,
    ).toBe(404)
    expect(
      (await app.request('/agent/devices/b1/box?teamId=team-1', { method: 'DELETE' })).status,
    ).toBe(200)
  })
  test('an administrator removes the team’s machine at the plain path with its trusts, never a teammate’s computer', async () => {
    const calls: string[] = []
    const app = buildApp(fakeBox(calls))
    const remove = (deviceId: string) =>
      app.request(`/agent/devices/${deviceId}?teamId=team-1`, { method: 'DELETE' })
    const laptopTrust = { ownerId: 'alice', deviceId: 'laptop', teamId: 'team-1', actorId: 'bob' }

    devices[key('alice', 'b2')] = boxDevice('alice', 'b2', { managerIds: [] })
    // Alice lets the administrator manage her laptop; managing it is not owning it.
    registerDevice('alice', 'laptop')
    devices[key('alice', 'laptop')]!.access = [
      { teamId: 'team-1', everyone: true, userIds: [], managerIds: ['user-1'] },
    ]
    shareTables.agent_device_share_trusts = [
      { ownerId: 'alice', deviceId: 'b2', teamId: 'team-1', actorId: 'bob' },
      laptopTrust,
    ]

    expect((await remove('laptop')).status).toBe(404)
    expect(devices[key('alice', 'laptop')]).toBeDefined()
    expect((await remove('b2')).status).toBe(200)
    expect(calls).toEqual(['delete b2'])
    expect(shareTables.agent_device_share_trusts).toEqual([laptopTrust])
  })
  test('Box routes deny strangers, removed members and cross-team calls before provider dispatch', async () => {
    const calls: string[] = []
    const target = boxDevice('host-owner', 'b1', { userIds: [], managerIds: [] })

    devices[key('host-owner', 'b1')] = target
    const app = buildApp(fakeBox(calls))

    for (const currentRole of ['ADMINISTRATOR', null] as const) {
      role = currentRole
      for (const action of ['pause', 'resume', 'desktop']) {
        const result = await app.request(`/agent/devices/b1/box/${action}?teamId=team-1`, {
          method: 'POST',
        })

        expect(result.status).toBe(404)
      }
    }
    // Removed members cannot delete it either.
    role = null
    expect(
      (await app.request('/agent/devices/b1/box?teamId=team-1', { method: 'DELETE' })).status,
    ).toBe(404)
    // Someone it is shared with may pause it, but deleting it is its owner's.
    role = 'EDITOR'
    target.access[0]!.userIds = ['user-1']
    expect(
      (await app.request('/agent/devices/b1/box?teamId=team-1', { method: 'DELETE' })).status,
    ).toBe(404)
    expect(
      (await app.request('/agent/devices/b1/box/pause?teamId=team-2', { method: 'POST' })).status,
    ).toBe(404)
    expect(calls).toEqual([])
    expect(devices[key('host-owner', 'b1')]).toBe(target)
    expect(
      (await app.request('/agent/devices/b1/box/pause?teamId=team-1', { method: 'POST' })).status,
    ).toBe(200)
    expect(calls).toEqual(['pause b1'])
  })

  test('only the Box’s owner sets its access; those who lose it have their streams closed', async () => {
    const target = boxDevice('host-owner', 'b1', { everyone: true })

    devices[key('host-owner', 'b1')] = target
    const app = buildApp(fakeBox([]))
    const put = (body: unknown, team = 'team-1') =>
      app.request(`/agent/devices/b1/box/access?teamId=${team}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

    // Those it is shared with, team administrators and former managers alike, are told why;
    // someone who left, or a call from another team, learns nothing.
    for (const currentRole of ['ADMINISTRATOR', 'EDITOR'] as const) {
      role = currentRole
      const refused = await put({ everyone: false, userIds: ['alice'] })

      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({
        error: {
          code: 'owner_only',
          message: 'Only the owner of this computer can change who it is shared with.',
        },
      })
    }
    role = null
    expect((await put({ everyone: false, userIds: ['alice'] })).status).toBe(404)
    role = 'EDITOR'
    expect((await put({ everyone: false, userIds: ['alice'] }, 'team-2')).status).toBe(404)
    expect(revoked).toEqual([])
    expect(devices[key('host-owner', 'b1')]?.access).toEqual(target.access)

    // The caller's own Box.
    delete devices[key('host-owner', 'b1')]
    devices[key('user-1', 'b1')] = boxDevice('user-1', 'b1', { everyone: true })

    // A non-member (someone who left, or another team's user) is dropped, not stored.
    const ok = await put({ everyone: false, userIds: ['alice', 'alice', 'outsider'] })

    expect(ok.status).toBe(200)
    expect(devices[key('user-1', 'b1')]?.access).toEqual([
      { teamId: 'team-1', everyone: false, userIds: ['alice'], managerIds: [] },
    ])
    // Bob lost access; Alice kept it.
    expect(revoked).toEqual([{ deviceIds: ['b1'], actorIds: ['bob'] }])
  })

  test('the device list reports a former manager as managing it and anyone else as using it', async () => {
    const target = boxDevice('host-owner', 'b1', { everyone: true })

    devices[key('host-owner', 'b1')] = target
    const app = buildApp(fakeBox([]))
    const list = async () =>
      (await (await app.request('/agent/devices?teamId=team-1')).json()) as {
        canCreateBox: boolean
        devices: { access: string; box?: { access?: unknown } }[]
      }

    machineState = 'running'
    const admin = await list()

    expect(admin.canCreateBox).toBe(true)
    expect(admin.devices[0]).toMatchObject({
      access: 'manage',
      ownerUserId: 'host-owner',
      box: { access: { everyone: true } },
    })
    // Everyone else it is shared with may do as much, but is told 'use' as before #7535, so
    // released clients still ask before moving work onto it.
    role = 'EDITOR'
    target.access[0]!.managerIds = []
    const member = await list()

    expect(member.canCreateBox).toBe(false)
    expect(member.devices[0]).toMatchObject({
      access: 'use',
      box: { access: { everyone: true } },
    })
  })

  test('only its owner sees when and from where a machine was last online', async () => {
    const target = {
      ...boxDevice('user-1', 'b1', { everyone: true }),
      lastSeenAt: new Date('2026-10-16T12:00:00Z'),
      lastSeen: { ip: '203.0.113.7', city: 'Taipei', country: 'TW' },
    }

    devices[key('host-owner', 'b1')] = target
    const app = buildApp(fakeBox([]))
    const list = async () =>
      (
        (await (await app.request('/agent/devices?teamId=team-1')).json()) as {
          devices: Record<string, unknown>[]
        }
      ).devices[0]

    machineState = 'running'
    expect(await list()).toMatchObject({
      lastSeenAt: '2026-10-16T12:00:00.000Z',
      lastSeen: { ip: '203.0.113.7', city: 'Taipei', country: 'TW' },
    })
    // A teammate's, shared with the caller as a manager before #7535.
    delete devices[key('user-1', 'b1')]
    devices[key('host-owner', 'b1')] = {
      ...target,
      userId: 'host-owner',
      access: boxDevice('host-owner', 'b1').access,
    }
    const member = await list()

    expect(member?.access).toBe('manage')
    expect(member?.lastSeenAt).toBeUndefined()
    expect(JSON.stringify(member)).not.toContain('203.0.113.7')
  })

  test('every viewer sees a Box whose host is restarting for an update, until it reports in again', async () => {
    const startedAt = new Date(Date.now() - 60_000)

    const base = boxDevice('host-owner', 'b1', { everyone: true, managerIds: [] })

    devices[key('host-owner', 'b1')] = {
      ...base,
      box: { ...base.box, updateStartedAt: startedAt },
      lastSeenAt: new Date(startedAt.getTime() - 60_000),
    }
    const app = buildApp(fakeBox([]))
    const box = async () =>
      (
        (await (await app.request('/agent/devices?teamId=team-1')).json()) as {
          devices: { box?: Record<string, unknown> }[]
        }
      ).devices[0]?.box

    machineState = 'running'
    role = 'EDITOR'
    expect(await box()).toMatchObject({ updateStartedAt: startedAt.toISOString() })
    // The host reported in after the update started: it is back.
    devices[key('host-owner', 'b1')]!.lastSeenAt = new Date()
    expect((await box())?.updateStartedAt).toBeUndefined()
  })

  test('metrics are read and demanded only for Boxes the viewer may use, under the transport owner', async () => {
    const box = (deviceId: string, userIds: string[]) =>
      boxDevice('host-owner', deviceId, { userIds, managerIds: [] })

    devices[key('host-owner', 'mine')] = box('mine', ['user-1'])
    devices[key('host-owner', 'theirs')] = box('theirs', ['alice'])
    onlineNow = true
    machineState = 'running'
    role = 'EDITOR'
    const app = buildApp(fakeBox([]))

    await app.request('/agent/devices?teamId=team-1&metrics=true')
    // Another team, or a removed member, demands nothing.
    await app.request('/agent/devices?teamId=team-2&metrics=true')
    role = null
    await app.request('/agent/devices?teamId=team-1&metrics=true')

    expect(metricsReads).toEqual(['host-owner:mine:true'])
  })

  test('admin dispatch uses the Box transport owner, never the viewing admin', async () => {
    devices[key('host-owner', 'b1')] = boxDevice('host-owner', 'b1')
    const owners: string[] = []
    const provider = fakeBox([])

    provider.pause = async (owner, id) => {
      owners.push(owner)

      return devices[key(owner, id)]!
    }
    const result = await buildApp(provider).request('/agent/devices/b1/box/pause?teamId=team-1', {
      method: 'POST',
    })

    expect(result.status).toBe(200)
    expect(owners).toEqual(['host-owner'])
  })

  test('list omits Boxes the viewer has no grant on, missing-team rows and removed viewers', async () => {
    role = 'EDITOR'
    const target = boxDevice('host-owner', 'b1', { userIds: ['user-1'], managerIds: [] })

    devices[key('host-owner', 'b1')] = target
    const app = buildApp(fakeBox([]))
    const list = async () =>
      (await (await app.request('/agent/devices?teamId=team-1')).json()) as { devices: unknown[] }

    expect((await list()).devices).toHaveLength(1)
    target.access[0]!.userIds = []
    expect((await list()).devices).toHaveLength(0)
    // An administrator role alone shows nothing.
    role = 'ADMINISTRATOR'
    expect((await list()).devices).toHaveLength(0)
    target.access[0]!.userIds = ['user-1']
    target.box.teamId = ''
    expect((await list()).devices).toHaveLength(0)
    target.box.teamId = 'team-1'
    role = null
    expect((await list()).devices).toHaveLength(0)
  })
  test('Box create rejects ordinary members, removed admins and admins of other teams', async () => {
    const calls: string[] = []
    const app = buildApp(fakeBox(calls))
    const create = (teamId: string) =>
      app.request('/agent/devices/boxes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ teamId }),
      })

    role = 'EDITOR'
    expect((await create('team-1')).status).toBe(403)
    role = null
    expect((await create('team-1')).status).toBe(403)
    role = 'ADMINISTRATOR'
    expect((await create('team-2')).status).toBe(403)
    expect(calls).toEqual([])
    expect((await create('team-1')).status).toBe(201)
    expect(calls).toHaveLength(1)
  })
  test('Box create passes the requested access, limited to current team members, to the provider', async () => {
    const calls: string[] = []
    const app = buildApp(fakeBox(calls))
    const create = (access?: { everyone: boolean; userIds: string[] }) =>
      app.request('/agent/devices', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ teamId: 'team-1', label: 'Shared box', vcpus: 4, access }),
      })
    const response = await create({ everyone: false, userIds: ['alice', 'alice', 'stranger'] })

    expect(response.status).toBe(201)
    expect(calls).toEqual(['create team-1 Shared box'])
    expect(await response.json()).toMatchObject({
      label: 'Shared box',
      box: { access: { everyone: false, userIds: ['alice'] } },
    })
    expect(await (await create({ everyone: true, userIds: [] })).json()).toMatchObject({
      box: { access: { everyone: true, userIds: [] } },
    })
    // Without a request, nobody but its owner uses it.
    const plain = (await (await create()).json()) as { box: { access?: unknown } }

    expect(plain.box.access).toEqual({ everyone: false, userIds: [] })
  })
})
