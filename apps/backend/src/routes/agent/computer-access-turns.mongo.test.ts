// Every way of losing a computer stops the turns running on it. The cancel goes through the real
// lookup; only the computer's end is replaced, and it accepts current team members only, as the
// tunnel holder does. Runs when TEST_MONGODB_URI is set.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { RuntimeTunnelClient } from '../../../../desktop/electron/main/local-runtime/tunnel-client.ts'

import { persistPreviewTurnContext } from './chat-preview-prepare'
import { defaultDependencies } from './routes-device-runtime'
import { createAgentDeviceRoutes } from './routes-devices'
import { createDeviceShareRoutes } from './routes-devices-share'

import type { AgentDevice } from '@/lib/agent/devices/store'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Handler } from 'hono'

import { clearConversationPreviewTurn, isTurnRevoked } from '@/lib/agent/db'
import { agentConversations } from '@/lib/agent/db/shared'
import {
  localRuntimeId,
  localRuntimeUrl,
  parseLocalRuntimeUrl,
} from '@/lib/agent/devices/local-runtime/address'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { attachRuntimeTunnel } from '@/lib/agent/devices/local-runtime/holder'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { revokeTeamMemberAccess } from '@/lib/agent/devices/local-share-revoke'
import { agentDevices, isActiveTeamMember } from '@/lib/agent/devices/store'
import { OpenAbAcpClient } from '@/lib/claude-code-preview/openab-acp-client'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams, users } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { registerAdminDirectoryRoutes } from '@/routes/admin/directory'
import { registerTeamComputerRoutes } from '@/routes/teams/computers'
import { registerTeamManagementRoutes } from '@/routes/teams/management'

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const ADMIN = new ObjectId()
const OWNER = new ObjectId()
const MATE = new ObjectId()
const teamId = TEAM.toHexString()
const admin = ADMIN.toHexString()
const owner = OWNER.toHexString()
const mate = MATE.toHexString()

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  await next()
})
scoped.use('*', requireTeamMember())
registerTeamComputerRoutes(scoped)
registerTeamManagementRoutes(scoped)
app.route('/teams/:teamId', scoped)
app.route('/', createAgentDeviceRoutes())
app.route('/', createDeviceShareRoutes())
registerAdminDirectoryRoutes({
  handle: (name: string, handler: Handler) => {
    if (name === 'admin.directory.teams.delete') app.delete('/admin/teams/:id', handler)
  },
} as never)
app.onError(errorHandler)

const request = async (actor: string, method: string, path: string, body?: unknown) => {
  const response = await app.request(path, {
    method,
    headers: { 'x-test-user': actor, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  expect(response.status).toBe(200)
}

/** A member's own computer shared with the team, or a cloud computer of theirs. */
async function computer(userId: string, cloudBy?: string, deviceId = `mac-${randomUUID()}`) {
  const device: AgentDevice = {
    userId,
    deviceId,
    label: 'Fictional computer',
    platform: 'darwin',
    allowLocalExec: true,
    access: [{ teamId, everyone: true, userIds: [], managerIds: [] }],
    ...(cloudBy ? { box: { teamId, createdBy: cloudBy } as AgentDevice['box'] } : {}),
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  await agentDevices().insertOne({ ...device })
  await runtimePresenceStore().put(userId, device.deviceId, {
    conn: 'test',
    seenAt: Date.now(),
    status: {
      agentInventory: true,
      agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } },
    } as never,
  })

  return device
}

/** A conversation of `userId` with a turn on the computer, sent by `sender` when shared. */
async function turn(userId: string, device: AgentDevice, sender?: string, { ended = false } = {}) {
  const ref = { userId: device.userId, deviceId: device.deviceId, provider: 'claude-code' as const }
  const openabSessionId = randomUUID()
  const sessionId = randomUUID()

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId,
    title: 'Fictional',
    firstMessage: '',
    messageCount: 1,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    runtimeId: localRuntimeId(ref),
    claudeCodePreview: {
      openabSessionId,
      runtimeUrl: localRuntimeUrl(ref, teamId, userId),
      createdAt: new Date(),
    },
  } as never)
  if (sender) {
    const turnKey = randomUUID()

    await persistPreviewTurnContext(
      { sessionId, teamId, userId, actorUserId: sender, origin: 'user' } as never,
      turnKey,
    )
    if (ended) await clearConversationPreviewTurn(sessionId, teamId, turnKey)
  }

  return openabSessionId
}

/** A turn that is being set up. */
async function preparing(userId: string, device: AgentDevice) {
  const sessionId = randomUUID()

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId,
    title: 'Fictional',
    firstMessage: '',
    messageCount: 1,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    runtimeId: localRuntimeId({ ...device, provider: 'claude-code' }),
  })

  return { sessionId, turnKey: await begin(sessionId, userId) }
}

async function begin(sessionId: string, userId: string) {
  const turnKey = randomUUID()

  await persistPreviewTurnContext({ sessionId, teamId, userId, origin: 'user' } as never, turnKey)

  return turnKey
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('losing a computer', () => {
  const stopped: string[] = []
  const endedBackground: boolean[] = []
  let offline = false
  /** Runs once, while the first cancel is still being delivered. */
  let duringCancel: (() => Promise<void>) | undefined
  const connects = ({ userId, deviceId }: AgentDevice) => {
    offline = false
    defaultDependencies().holder.connectionChanged?.(userId, deviceId, true)
  }
  let connect: ReturnType<typeof spyOn>
  let fakeConnect: (endpoint: { url: string }) => Promise<unknown>
  const realConnect = OpenAbAcpClient.connect.bind(OpenAbAcpClient)
  const expectStopped = async (...turns: string[]) => {
    await Bun.sleep(500)
    expect(new Set(stopped)).toEqual(new Set(turns))
  }

  beforeAll(async () => {
    await connectDb()
    fakeConnect = async (endpoint: { url: string }) => {
      const to = parseLocalRuntimeUrl(endpoint.url)

      if (offline) throw new Error('The computer is offline')
      if (!to || !(await isActiveTeamMember(to.actorId, to.teamId)))
        throw new Error('You are not in this team')

      return {
        initialize: () => Promise.resolve(),
        cancel: (sessionId: string, _delivery: boolean, stopBackground: boolean) => {
          stopped.push(sessionId)
          endedBackground.push(stopBackground)
        },
        getSessionExecutionState: async () => {
          const run = duringCancel

          duringCancel = undefined
          await run?.()

          return {}
        },
        close: () => null,
      }
    }
    connect = spyOn(OpenAbAcpClient, 'connect').mockImplementation(fakeConnect as never)
  })

  beforeEach(async () => {
    stopped.length = 0
    endedBackground.length = 0
    offline = false
    duringCancel = undefined
    await teams().deleteOne({ _id: OTHER_TEAM })
    await agentConversations().deleteMany({ teamId })
    await agentDevices().deleteMany({ 'access.teamId': teamId })
    await teams().deleteOne({ _id: TEAM })
    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      ownerID: ADMIN,
      members: [
        { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: new Date() },
        { userId: OWNER, role: 'ADMINISTRATOR', joinedAt: new Date() },
        { userId: MATE, role: 'EDITOR', joinedAt: new Date() },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never)
    await users().deleteMany({ _id: { $in: [ADMIN, OWNER, MATE] } })
    await users().insertMany(
      [ADMIN, OWNER, MATE].map((_id) => ({
        _id,
        email: `${_id.toHexString()}@example.com`,
        createdAt: new Date(),
      })) as never,
    )
  })

  afterAll(async () => {
    connect.mockRestore()
    await teams().deleteOne({ _id: OTHER_TEAM })
    await agentConversations().deleteMany({ teamId })
    await agentDevices().deleteMany({ 'access.teamId': teamId })
    await teams().deleteOne({ _id: TEAM })
    await users().deleteMany({ _id: { $in: [ADMIN, OWNER, MATE] } })
    await closeDb()
  })

  const nobodyBut = { everyone: false, userIds: [] }
  /** What the team routes do: the membership is gone before the access is revoked. */
  const leave = async (who: ObjectId) => {
    await teams().updateOne({ _id: TEAM }, { $pull: { members: { userId: who } } })
    await revokeTeamMemberAccess(teamId, who.toHexString(), {
      actorUserId: who.toHexString(),
      via: 'leave',
    } as never)
  }

  test('removing your own computer stops every turn on it', async () => {
    const device = await computer(owner)
    const own = await turn(owner, device)
    const theirs = await turn(mate, device)

    await request(owner, 'DELETE', `/devices/${device.deviceId}?teamId=${teamId}`)
    await expectStopped(own, theirs)
  })

  test('removing your own computer also stops a turn begun while it was stopping', async () => {
    const device = await computer(owner)
    const first = await turn(owner, device)
    let late = ''

    duringCancel = async () => {
      late = await turn(mate, device)
    }
    await request(owner, 'DELETE', `/devices/${device.deviceId}?teamId=${teamId}`)
    await expectStopped(first, late)
  })

  test('deleting the team also stops a turn begun while it was stopping', async () => {
    const device = await computer(owner)
    const first = await turn(owner, device)
    let late = ''

    duringCancel = async () => {
      late = await turn(mate, device)
    }
    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': admin },
    })

    expect(response.status).toBe(204)
    await expectStopped(first, late)
  })

  test('a turn being set up is revoked for its sender only, and only that turn', async () => {
    const device = await computer(owner)
    const theirs = await preparing(mate, device)
    const own = await preparing(owner, device)

    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await Bun.sleep(500)
    expect(await isTurnRevoked(theirs.sessionId, theirs.turnKey)).toBe(true)
    expect(await isTurnRevoked(own.sessionId, own.turnKey)).toBe(false)
    const later = await begin(theirs.sessionId, mate)

    expect(await isTurnRevoked(theirs.sessionId, later)).toBe(false)
  })

  test('removing a computer or deleting a team also revokes a turn being set up', async () => {
    const removed = await computer(owner)
    const first = await preparing(mate, removed)

    await request(owner, 'DELETE', `/devices/${removed.deviceId}?teamId=${teamId}`)
    expect(await isTurnRevoked(first.sessionId, first.turnKey)).toBe(true)
    const second = await preparing(mate, await computer(mate))

    await app.request(`/teams/${teamId}`, { method: 'DELETE', headers: { 'x-test-user': admin } })
    expect(await isTurnRevoked(second.sessionId, second.turnKey)).toBe(true)
  })

  test('a slow cancel does not revoke a turn begun after it was sent', async () => {
    const device = await computer(owner)
    const openabSessionId = await turn(mate, device, mate)
    const { sessionId } = (await agentConversations().findOne({
      'claudeCodePreview.openabSessionId': openabSessionId,
    }))!
    let later = ''

    duringCancel = async () => {
      later = await begin(sessionId, owner)
    }
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped(openabSessionId)
    expect(await isTurnRevoked(sessionId, later)).toBe(false)
  })

  test('unsharing a computer', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device)

    await turn(owner, device)
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped(theirs)
  })

  test('unsharing a computer leaves one with a similar id alone', async () => {
    const other = await computer(owner, undefined, 'desk-1')
    const unshared = await computer(owner, undefined, 'desk.1')

    await turn(mate, other)
    await request(owner, 'PUT', `/devices/${unshared.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped()
  })

  test('changing who may use a cloud computer', async () => {
    const device = await computer(owner, owner)
    const theirs = await turn(mate, device)

    await turn(owner, device)
    await request(
      owner,
      'PUT',
      `/devices/${device.deviceId}/box/access?teamId=${teamId}`,
      nobodyBut,
    )
    await expectStopped(theirs)
  })

  test('leaving stops their turns on cloud computers and on others’ computers', async () => {
    const shared = await computer(owner)
    const cloud = await computer(owner, owner)
    const theirs = [await turn(mate, shared), await turn(mate, cloud)]

    await turn(owner, shared)
    await leave(MATE)
    await expectStopped(...theirs)
  })

  test('leaving stops their own turn on a cloud computer they made', async () => {
    const cloud = await computer(mate, mate)

    const theirs = await turn(mate, cloud)

    await leave(MATE)
    await expectStopped(theirs)
  })

  test('an owner leaving stops teammates’ turns on their computer', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device)

    await turn(owner, device)
    await leave(OWNER)
    await expectStopped(theirs)
  })

  test('a turn in a shared conversation belongs to whoever sent it', async () => {
    const device = await computer(owner)
    const sentByRemoved = await turn(owner, device, mate)

    await turn(mate, device, owner)
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped(sentByRemoved)
  })

  test('what a turn leaves running is still its sender’s after it ends', async () => {
    const device = await computer(owner)
    const sentByRemoved = await turn(owner, device, mate, { ended: true })

    await turn(mate, device, owner, { ended: true })
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped(sentByRemoved)
  })

  test('an administrator removing a computer drops access before stopping turns', async () => {
    const device = await computer(owner)
    let grantedAtRevoke: boolean | undefined
    const publish = spyOn(tunnelBus(), 'publish').mockImplementation((async () => {
      const stored = await agentDevices().findOne({ deviceId: device.deviceId })

      grantedAtRevoke = stored?.access?.some((grant) => grant.teamId === teamId) ?? false
    }) as never)

    await request(admin, 'DELETE', `/teams/${teamId}/computers/${owner}/${device.deviceId}`)
    publish.mockRestore()
    expect(grantedAtRevoke).toBe(false)
  })

  test('an administrator removing a computer from the team', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device)

    await turn(owner, device)
    await request(admin, 'DELETE', `/teams/${teamId}/computers/${owner}/${device.deviceId}`)
    await expectStopped(theirs)
  })

  test('deleting the team stops every turn, on anyone’s own computer too', async () => {
    const shared = await computer(owner)
    const personal = await computer(mate)
    const turns = [
      await turn(mate, shared),
      await turn(owner, shared),
      await turn(mate, personal),
      await turn(owner, shared, mate),
    ]

    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': admin },
    })

    expect(response.status).toBe(204)
    await expectStopped(...turns)
  })

  test('deleting the team reaches every computer, running turns first', async () => {
    const turns: string[] = []

    for (let index = 0; index < 12; index += 1)
      turns.push(await turn(mate, await computer(owner), mate, { ended: true }))
    const running = await turn(mate, await computer(mate), mate)

    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': admin },
    })

    expect(response.status).toBe(204)
    await expectStopped(...turns, running)
    // In the first batch of cancels, ahead of the ended conversations.
    expect(stopped.indexOf(running)).toBeLessThan(8)
  })

  test('an instance admin deleting the team stops every turn', async () => {
    const theirs = [await turn(mate, await computer(owner)), await turn(mate, await computer(mate))]
    const response = await app.request(`/admin/teams/${teamId}`, { method: 'DELETE' })

    expect(response.status).toBe(204)
    await expectStopped(...theirs)
  })

  test('a computer that was offline is told again when it connects', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device, undefined, { ended: true })

    await turn(owner, device)
    offline = true
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped()
    connects(device)
    await expectStopped(theirs)
    expect(endedBackground).toEqual([true])
    // Delivery was confirmed: later connects send nothing more.
    connects(device)
    await Bun.sleep(500)
    connects(device)
    await Bun.sleep(500)
    expect(stopped).toEqual([theirs])
  })

  /** The computer's end as it really is: the Desktop's tunnel client, on the backend's holder. */
  async function tunnelTo({ userId, deviceId }: AgentDevice) {
    const opened: string[] = []
    const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>()
    const emit = (type: string, event: { data?: unknown } = {}) => {
      for (const listener of listeners.get(type) ?? []) listener(event)
    }
    const socket = {
      readyState: 1,
      addEventListener: (type: string, listener: (event: { data?: unknown }) => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener])
      },
      send: (data: string) => tunnel.receive(data),
      close: () => null,
    }
    const tunnel = await attachRuntimeTunnel(
      userId,
      deviceId,
      {
        send: (frame) => emit('message', { data: JSON.stringify(frame) }),
        close: () => null,
      },
      {
        bus: tunnelBus(),
        presence: runtimePresenceStore(),
        isMember: isActiveTeamMember,
        heartbeatMs: 60_000,
      },
    )
    const client = new RuntimeTunnelClient({
      connectBackend: () => socket,
      // The agent that ran the turn is switched off.
      connectRuntime: (_purpose, provider) => {
        opened.push(provider)

        return null
      },
      status: () => ({ agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } }),
    })

    client.start()
    emit('open')
    await Bun.sleep(100)

    return {
      opened,
      stop: () => {
        client.stop()
        tunnel.closed(1000, '')
      },
    }
  }

  test('a cancel for an agent that is not running is not sent again', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device, undefined, { ended: true })

    await agentDevices().updateOne(
      { deviceId: device.deviceId },
      { $set: { access: [{ teamId, ...nobodyBut, managerIds: [] }] } },
    )
    connect.mockImplementation(realConnect as never)
    const tunnel = await tunnelTo(device)

    try {
      connects(device)
      await Bun.sleep(500)
      connects(device)
      await Bun.sleep(500)
      expect(tunnel.opened).toEqual(['claude-code'])
      const stored = await agentConversations().findOne({
        'claudeCodePreview.openabSessionId': theirs,
      })

      expect(stored?.claudeCodePreviewContext?.revokedStopAt).toBeInstanceOf(Date)
    } finally {
      tunnel.stop()
      connect.mockImplementation(fakeConnect as never)
    }
  })

  test('connecting leaves a turn begun after the lookup by someone who may use it', async () => {
    const device = await computer(owner)

    // Eight running turns fill the first batch; the ended one is read again only after it.
    for (let index = 0; index < 8; index += 1) await turn(mate, device, mate)
    const later = await turn(mate, device, mate, { ended: true })
    const { sessionId } = (await agentConversations().findOne({
      'claudeCodePreview.openabSessionId': later,
    }))!

    offline = true
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped()
    const computerEnd = connect.getMockImplementation() as (endpoint: unknown) => Promise<unknown>
    const gate = Promise.withResolvers<null>()

    connect.mockImplementation(async (endpoint: unknown) => {
      await gate.promise

      return computerEnd(endpoint)
    })
    connects(device)
    await Bun.sleep(500)
    await persistPreviewTurnContext(
      { sessionId, teamId, userId: mate, actorUserId: owner, origin: 'user' } as never,
      randomUUID(),
    )
    gate.resolve(null)
    await Bun.sleep(500)
    connect.mockImplementation(computerEnd)
    expect(stopped).toHaveLength(8)
    expect(stopped).not.toContain(later)
  })

  test('connecting cancels nothing at another computer’s address', async () => {
    const elsewhere = await computer(owner)
    const device = await computer(owner)
    const theirs = await turn(mate, elsewhere)

    // Filed under this computer, while the stored address still names the other one.
    await agentConversations().updateOne(
      { 'claudeCodePreview.openabSessionId': theirs },
      { $set: { runtimeId: localRuntimeId({ ...device, provider: 'claude-code' }) } },
    )
    await agentDevices().updateOne(
      { userId: owner, deviceId: device.deviceId },
      { $set: { access: [{ teamId, everyone: false, userIds: [], managerIds: [] }] } },
    )
    connects(device)
    await expectStopped()
  })

  test('connecting stops what every agent on the computer has for them', async () => {
    const device = await computer(owner)
    const theirs = await turn(mate, device)

    await agentConversations().updateOne(
      { 'claudeCodePreview.openabSessionId': theirs },
      { $set: { runtimeId: `${localRuntimeId({ ...device, provider: 'claude-code' })}_codex` } },
    )
    offline = true
    await request(owner, 'PUT', `/devices/${device.deviceId}/share?teamId=${teamId}`, {
      level: 'full',
      ...nobodyBut,
    })
    await expectStopped()
    connects(device)
    await expectStopped(theirs)
  })

  test('connecting stops nothing of people who may still use the computer', async () => {
    const shared = await computer(owner)
    const cloud = await computer(owner, owner)

    for (const device of [shared, cloud]) {
      await turn(mate, device)
      await turn(owner, device)
      connects(device)
    }
    await expectStopped()
  })

  test('a computer offline while its team was deleted is told when it connects', async () => {
    await teams().insertOne({
      _id: OTHER_TEAM,
      name: 'Another test team',
      ownerID: MATE,
      members: [{ userId: MATE, role: 'ADMINISTRATOR', joinedAt: new Date() }],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never)
    const device = await computer(mate)
    const theirs = await turn(mate, device)

    offline = true
    await app.request(`/teams/${teamId}`, { method: 'DELETE', headers: { 'x-test-user': admin } })
    await expectStopped()
    connects(device)
    await expectStopped(theirs)
  })

  test('deleting the team closes open streams to its computers', async () => {
    const devices = [await computer(owner), await computer(mate, owner)]
    const closed: string[] = []
    const publish = spyOn(tunnelBus(), 'publish').mockImplementation(((
      channel: string,
      data: string,
    ) => {
      const message = JSON.parse(data) as { t: string; actorId: string; teamId: string }

      if (message.t === 'revoke-actor')
        closed.push(`${channel} ${message.actorId} ${message.teamId}`)

      return Promise.resolve()
    }) as never)
    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': admin },
    })

    publish.mockRestore()
    expect(response.status).toBe(204)
    expect(new Set(closed)).toEqual(
      new Set(
        devices.flatMap((device) =>
          [admin, owner, mate].map(
            (actor) => `${holderChannel(device.userId, device.deviceId)} ${actor} ${teamId}`,
          ),
        ),
      ),
    )
  })

  test('deleting the team closes streams even when a cancel does not finish', async () => {
    const device = await computer(owner)

    await turn(mate, device)
    connect.mockImplementationOnce(() => new Promise(() => {}))
    const closed: string[] = []
    const publish = spyOn(tunnelBus(), 'publish').mockImplementation(((channel: string) => {
      closed.push(channel)

      return Promise.resolve()
    }) as never)
    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': admin },
    })

    publish.mockRestore()
    expect(response.status).toBe(204)
    expect(closed).toContain(holderChannel(device.userId, device.deviceId))
  }, 20_000)

  test('someone who may not delete the team stops nothing', async () => {
    const device = await computer(owner)

    await turn(mate, device)
    const response = await app.request(`/teams/${teamId}`, {
      method: 'DELETE',
      headers: { 'x-test-user': owner },
    })

    expect(response.status).toBe(403)
    await expectStopped()
  })
})
