import { beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { createLocalTunnelBus, sendHere } from '@/lib/agent/devices/local-runtime/bus'
import { openLocalDesktop } from '@/lib/agent/devices/local-runtime/instances'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { holderChannel, streamChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { AppError, errorHandler } from '@/lib/errors'
import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { requestLog } from '@/middleware/request-log'

import {
  openRuntimeDesktop,
  runtimeDesktopSessionId,
  runtimeDesktopTarget,
} from './runtime-desktop'
import { runtimeDesktopEvents } from './runtime-desktop-stream'
import { ownComputer } from './session-desktops'

import type { HolderMessage, LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { WSContext, WSEvents } from 'hono/ws'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/runtime-desktop.test.ts

const runtimeId = localRuntimeId({ userId: 'owner', deviceId: 'box', provider: 'claude-code' })
let conversation: Record<string, unknown> | null
// The owner's registered computers: `box` and `mac`, which has no agent.
let box: { teamId: string; createdBy?: string } | undefined
// The computer's grants in a team: who uses it, and who manages it.
let access: { teamId: string; everyone: boolean; userIds: string[]; managerIds: string[] }[] = []

useAgentDeviceStore({
  getAgentDevice: (async (userId: string, deviceId: string) =>
    userId === 'owner' && (deviceId === 'box' || deviceId === 'mac')
      ? { userId, deviceId, access, ...(box ? { box } : {}) }
      : null) as never,
})

useAgentDb({ getReadableConversation: () => conversation })
useRuntimeCatalog({
  // `boxmate` reaches the owner's Box through its team; `mate` only through a share.
  requireRuntimeInstance: (async (
    _team: string,
    runtime: string,
    user?: string,
    options: { shared?: boolean } = {},
  ) => {
    if (
      !runtime.startsWith('local_owner_box') ||
      (user !== 'owner' && user !== 'boxmate' && !(user === 'mate' && options.shared))
    )
      throw new Error('runtime not found')

    return { id: runtimeId, label: 'Box', status: 'active', kind: 'local', provider: 'claude-code' }
  }) as never,
})

const presence = createMemoryPresenceStore()
const bus = createLocalTunnelBus()
const status = {
  agents: {},
  desktops: [{ display: 2, sessionId: 'chat' }],
  desktopOpen: true,
} as unknown as LocalRuntimeStatus

beforeEach(async () => {
  conversation = { userId: 'owner', teamId: 'team', runtimeId }
  box = undefined
  access = []
  await presence.claim('owner', 'box', 'conn')
  await presence.put('owner', 'box', { conn: 'conn', status, seenAt: Date.now() })
})

test('the owner reaches a display the Box reports as this conversation’s; a teammate who may not reply does not', async () => {
  expect(await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)).toEqual({
    userId: 'owner',
    deviceId: 'box',
    teamId: 'team',
    sessionId: 'chat',
    display: 2,
    viewer: 'owner',
  })
  for (const [user, display] of [
    ['mate', '2'],
    ['owner', '3'],
    ['owner', 'x'],
  ] as const) {
    conversation = { userId: 'owner', teamId: 'team', runtimeId }
    await expect(runtimeDesktopTarget('team', user, 'chat', display, presence)).rejects.toThrow(
      'not found',
    )
  }
  conversation = { userId: 'owner', teamId: 'team', runtimeId: 'managed-1' }
  await expect(runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)).rejects.toThrow(
    'not found',
  )
})

test('an encrypted team’s computers show and open no screen', async () => {
  const team = spyOn(teamEncryption, 'teamCapabilities').mockResolvedValue(capabilities('on'))
  const open = async () => {
    throw new Error('asked')
  }

  for (const refused of [
    () => runtimeDesktopTarget('team', 'owner', 'chat', '2', presence),
    () => openRuntimeDesktop('team', 'owner', 'chat', { presence, open }),
  ])
    await expect(refused()).rejects.toMatchObject({
      status: 409,
      code: 'team_end_to_end_encrypted',
    })
  team.mockRestore()
})

test('opening by hand always asks the Box, which answers the display it holds or claims one', async () => {
  const opened: unknown[] = []
  const open = async (target: unknown, sessionId: string) => {
    opened.push([target, sessionId])

    return opened.length === 1 ? 2 : 3
  }
  const asked = [{ userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }, 'chat']

  // #2954: it reports :2 held, but the desktop behind it may have exited; asking brings it back.
  expect(await openRuntimeDesktop('team', 'owner', 'chat', { presence, open })).toEqual({
    display: 2,
  })
  expect(opened).toEqual([asked])
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [] },
    seenAt: Date.now(),
  })
  expect(await openRuntimeDesktop('team', 'owner', 'chat', { presence, open })).toEqual({
    display: 3,
  })
  expect(opened).toEqual([asked, asked])
  // A Box on an older bundle has a pool but cannot open one on request.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [], desktopOpen: undefined },
    seenAt: Date.now(),
  })
  await expect(openRuntimeDesktop('team', 'owner', 'chat', { presence, open })).rejects.toThrow(
    'not found',
  )
  // Not the owner, or a host without a desktop pool: nothing to open.
  await expect(openRuntimeDesktop('team', 'mate', 'chat', { presence, open })).rejects.toThrow(
    'not found',
  )
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { agents: {} } as unknown as LocalRuntimeStatus,
    seenAt: Date.now(),
  })
  await expect(openRuntimeDesktop('team', 'owner', 'chat', { presence, open })).rejects.toThrow(
    'not found',
  )
  expect(opened).toHaveLength(2)
})

test('connecting opens a desktop the host dropped while nobody watched, as opening by hand does', async () => {
  const opened: unknown[] = []
  const open = async (target: unknown, sessionId: string) => {
    opened.push([target, sessionId])

    return 2
  }
  const refuse = async () => {
    throw new Error('refused')
  }

  // A Mac drops a screen's lock three minutes after its last viewer, so a card shown later finds it gone.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [] },
    seenAt: Date.now(),
  })
  expect(
    await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, open),
  ).toMatchObject({ sessionId: 'chat', display: 2 })
  expect(opened).toEqual([
    [{ userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }, 'chat'],
  ])
  // An open stream's invitation recheck passes no `open`: it only looks, every two seconds.
  await expect(runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)).rejects.toThrow(
    'not found',
  )
  // Another display than the one asked for, or a refusal, is not it.
  await expect(
    runtimeDesktopTarget('team', 'owner', 'chat', '3', presence, undefined, open),
  ).rejects.toThrow('not found')
  await expect(
    runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, refuse),
  ).rejects.toThrow('not found')
  // A host that cannot open on request is not asked.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [], desktopOpen: undefined },
    seenAt: Date.now(),
  })
  await expect(
    runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, open),
  ).rejects.toThrow('not found')
  expect(opened).toHaveLength(2)
})

test('a host that refuses to open on connecting says why instead of answering not found', async () => {
  const refuse = async () => {
    throw new AppError(409, 'agent_instance_failed', 'Screen Recording is not allowed yet')
  }

  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [] },
    seenAt: Date.now(),
  })
  await expect(
    runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, refuse),
  ).rejects.toMatchObject({ status: 409, message: 'Screen Recording is not allowed yet' })
  // A pool desktop the host still lists connects: it can be running though its panel is not.
  await presence.put('owner', 'box', { conn: 'conn', status, seenAt: Date.now() })
  expect(
    await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, refuse),
  ).toMatchObject({ sessionId: 'chat', display: 2 })
  // A Mac still lists the session for three minutes after its last viewer, with no screen behind it.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, ownScreen: true },
    seenAt: Date.now(),
  })
  await expect(
    runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, refuse),
  ).rejects.toMatchObject({ status: 409, message: 'Screen Recording is not allowed yet' })
  // No answer in time is not a refusal: a desktop the host lists still connects.
  expect(
    await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence, undefined, async () => {
      throw new AppError(504, 'agent_instance_timeout', 'The computer did not answer in time.')
    }),
  ).toMatchObject({ sessionId: 'chat', display: 2 })
})

test('a host that refuses a second agent desktop open logs the refusal alongside the 409 response', async () => {
  const replica = createLocalTunnelBus()
  const refusal = 'This computer’s screen is open in another agent. Close it there first.'
  const requestLines: Record<string, unknown>[] = []
  const warn = spyOn(console, 'warn').mockImplementation(() => null)

  await presence.put('owner', 'box', {
    conn: 'conn',
    status: {
      agents: {},
      agentInstances: true,
      desktops: [{ display: 0, sessionId: 'first-agent' }],
      desktopOpen: true,
    },
    seenAt: Date.now(),
  })

  let stream = ''

  await replica.subscribe(holderChannel('owner', 'box'), (raw) => {
    const frame = JSON.parse(raw) as HolderMessage

    if (frame.t === 'open') {
      stream = frame.s
      void replica.publish(streamChannel(stream), JSON.stringify({ t: 'opened' }))
    } else if (frame.t === 'data') {
      void replica.publish(
        streamChannel(stream),
        JSON.stringify({ t: 'data', d: JSON.stringify({ ok: false, error: refusal }) }),
      )
    }
  })

  const app = new Hono()

  app.use(
    '*',
    requestLog((_level, _event, properties) => {
      requestLines.push(properties ?? {})
    }),
  )
  app.post('/teams/:teamId/runtime-desktop/:sessionId', async (c) =>
    c.json(
      await openRuntimeDesktop(c.req.param('teamId'), 'owner', c.req.param('sessionId'), {
        presence,
        open: (target, sessionId) =>
          openLocalDesktop(target, sessionId, { deps: { bus: replica, presence } }),
      }),
    ),
  )
  app.onError(errorHandler)

  try {
    const res = await app.request('/teams/team/runtime-desktop/second-agent', { method: 'POST' })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      error: { code: 'agent_instance_failed', message: refusal },
    })
    expect(requestLines[0]).toMatchObject({
      status: 409,
      error_code: 'agent_instance_failed',
    })
    const logged = warn.mock.calls
      .map((call) => JSON.parse(String(call[0])) as Record<string, unknown>)
      .find((line) => line.event === 'agent.local_runtime.instance_request_failed')

    expect(logged).toMatchObject({
      level: 'warn',
      event: 'agent.local_runtime.instance_request_failed',
      device_id: 'box',
      method: 'desktop',
      error_code: 'agent_instance_failed',
      reason: refusal,
    })
  } finally {
    warn.mockRestore()
  }
})

test('a computer’s own desktop opens from its runtime, for its owner alone', async () => {
  const lock = 'runtime:local_owner_box'
  const codex = {
    runtimeId: localRuntimeId({ userId: 'owner', deviceId: 'box', provider: 'codex' }),
  }
  const opened: unknown[] = []
  const open = async (target: unknown, sessionId: string) => {
    opened.push([target, sessionId])

    return 3
  }

  expect(runtimeDesktopSessionId({ userId: 'owner', deviceId: 'box' })).toBe(lock)
  // The conversation's :2 is not the computer's: the Box is asked for one under the computer's lock.
  expect(await openRuntimeDesktop('team', 'owner', { runtimeId }, { presence, open })).toEqual({
    display: 3,
  })
  expect(opened).toEqual([
    [{ userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }, lock],
  ])
  await expect(runtimeDesktopTarget('team', 'owner', { runtimeId }, '2', presence)).rejects.toThrow(
    'not found',
  )
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [...(status.desktops ?? []), { display: 3, sessionId: lock }] },
    seenAt: Date.now(),
  })
  // Every agent on the computer shares its one desktop: the computer is asked again under its lock.
  expect(await openRuntimeDesktop('team', 'owner', codex, { presence, open })).toEqual({
    display: 3,
  })
  expect(await runtimeDesktopTarget('team', 'owner', codex, '3', presence)).toEqual({
    userId: 'owner',
    deviceId: 'box',
    teamId: 'team',
    sessionId: lock,
    display: 3,
    viewer: 'owner',
  })
  // Neither a teammate the computer is shared with nor a member of the Box's team.
  for (const user of ['mate', 'boxmate']) {
    await expect(
      openRuntimeDesktop('team', user, { runtimeId }, { presence, open }),
    ).rejects.toThrow('not found')
    await expect(runtimeDesktopTarget('team', user, { runtimeId }, '3', presence)).rejects.toThrow(
      'not found',
    )
  }
  await expect(
    runtimeDesktopTarget('team', 'owner', { runtimeId: 'managed-1' }, '3', presence),
  ).rejects.toThrow('not found')
  expect(opened).toEqual([
    [{ userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }, lock],
    [{ userId: 'owner', actorId: 'owner', deviceId: 'box', teamId: 'team' }, lock],
  ])
})

test('a computer with no agent still opens its own desktop, for its owner in its team', async () => {
  // No agent CLI is installed there, so the catalog lists no runtime for it.
  const mac = { userId: 'owner', deviceId: 'mac' }
  const own = { runtimeId: 'local_owner_mac' }
  const opened: string[] = []
  const open = async (target: { actorId: string }) => {
    opened.push(target.actorId)

    return 0
  }
  const report = (status: Partial<LocalRuntimeStatus>) =>
    presence.put('owner', 'mac', {
      conn: 'conn',
      status: { agents: {}, ...status } as LocalRuntimeStatus,
      seenAt: Date.now(),
    })
  const refused = async (user: string, target = own) => {
    await expect(openRuntimeDesktop('team', user, target, { presence, open })).rejects.toThrow(
      'not found',
    )
  }

  // Offline: no address and nothing opens.
  expect((await ownComputer(mac, 'owner', presence)).desktopRuntimeId).toBeUndefined()
  await refused('owner')
  // Online, but its host does not say it opens its screen (an older bundle, or not a Mac).
  await presence.claim('owner', 'mac', 'conn')
  await report({})
  expect((await ownComputer(mac, 'owner', presence)).desktopRuntimeId).toBeUndefined()
  await refused('owner')
  expect(opened).toEqual([])

  const app = { version: '0.120.0', update: { version: '0.121.0', ready: true } }

  await report({ desktopOpen: true, app, customAgentRemote: true, customProviders: ['codex'] })
  // 0.120.0 is older than the oldest supported Desktop, which everyone who sees it is told.
  expect(await ownComputer(mac, 'owner', presence)).toEqual({
    desktopRuntimeId: own.runtimeId,
    app,
    customAgentRemote: true,
    customProviders: ['codex'],
    outdated: 'desktop',
  })
  expect(await openRuntimeDesktop('team', 'owner', own, { presence, open })).toEqual({ display: 0 })
  expect(opened).toEqual(['owner'])
  // Only its own person: not a teammate it is shared with, nor anyone naming it as theirs.
  // Giving its agents a custom provider is for everyone it is shared with.
  expect(await ownComputer(mac, 'mate', presence)).toEqual({
    customProviders: ['codex'],
    outdated: 'desktop',
  })
  await refused('mate')
  await refused('mate', { runtimeId: 'local_mate_mac' })
  await expect(runtimeDesktopTarget('team', 'mate', own, '0', presence)).rejects.toThrow(
    'not found',
  )
  // Not a computer that was removed, though its host is still connected.
  await presence.claim('owner', 'gone', 'conn')
  await presence.put('owner', 'gone', {
    conn: 'conn',
    status: { agents: {}, desktopOpen: true } as unknown as LocalRuntimeStatus,
    seenAt: Date.now(),
  })
  await refused('owner', { runtimeId: 'local_owner_gone' })
  // A Box's owner opens it by its runtime like any computer of theirs, only inside its own team.
  box = { teamId: 'team' }
  const boxed = { ...mac, box }

  expect(await ownComputer(boxed, 'owner', presence)).toEqual({
    customAgentRemote: true,
    desktopRuntimeId: own.runtimeId,
    app,
    customProviders: ['codex'],
    outdated: 'desktop',
  })
  expect(await openRuntimeDesktop('team', 'owner', own, { presence, open })).toEqual({ display: 0 })
  box = { teamId: 'other' }
  await refused('owner')
  expect(opened).toEqual(['owner', 'owner'])
})

test("a team Box's own desktop opens for everyone it is shared with there; anyone's own computer only for them", async () => {
  const mac = { runtimeId: 'local_owner_mac' }
  const opened: string[] = []
  const open = async (target: { actorId: string }) => {
    opened.push(target.actorId)

    return 2
  }
  const refused = async (user: string, team = 'team') => {
    await expect(openRuntimeDesktop(team, user, mac, { presence, open })).rejects.toThrow(
      'not found',
    )
  }

  await presence.claim('owner', 'mac', 'conn')
  await presence.put('owner', 'mac', {
    conn: 'conn',
    status: { agents: {}, desktopOpen: true } as unknown as LocalRuntimeStatus,
    seenAt: Date.now(),
  })
  access = [{ teamId: 'team', everyone: false, userIds: ['member'], managerIds: ['boss'] }]
  // Someone's own computer: only them, not whoever manages or uses its share.
  await refused('boss')
  await refused('member')
  expect(await openRuntimeDesktop('team', 'owner', mac, { presence, open })).toEqual({ display: 2 })
  // A team Box: also everyone it is shared with, never a stranger, nor in another team.
  box = { teamId: 'team', createdBy: 'owner' }
  expect(await openRuntimeDesktop('team', 'boss', mac, { presence, open })).toEqual({ display: 2 })
  expect(await openRuntimeDesktop('team', 'member', mac, { presence, open })).toEqual({
    display: 2,
  })
  await refused('stranger')
  await refused('boss', 'other')
  expect(opened).toEqual(['owner', 'boss', 'member'])
  // The device list offers its runtime id to whoever it opens for.
  const device = { userId: 'owner', deviceId: 'mac', box }

  for (const viewer of ['boss', 'member'])
    expect(
      (await ownComputer({ ...device, managesBox: true }, viewer, presence)).desktopRuntimeId,
    ).toBe(mac.runtimeId)
  expect((await ownComputer(device, 'member', presence)).desktopRuntimeId).toBeUndefined()
})

test('only the owner of a computer hears it takes a Custom ACP, a Box by who made it', async () => {
  await presence.claim('owner', 'mac', 'conn')
  await presence.put('owner', 'mac', {
    conn: 'conn',
    status: { agents: {}, customAgentRemote: true } as unknown as LocalRuntimeStatus,
    seenAt: Date.now(),
  })
  const heard = async (viewer: string, box?: { teamId: string; createdBy: string }) =>
    (
      await ownComputer(
        { userId: 'owner', deviceId: 'mac', managesBox: Boolean(box), ...(box && { box }) },
        viewer,
        presence,
      )
    ).customAgentRemote

  expect(await heard('owner')).toBe(true)
  expect(await heard('member')).toBeUndefined()
  expect(await heard('maker', { teamId: 'team', createdBy: 'maker' })).toBe(true)
  // Whoever connected a Box before it changed hands is not its owner.
  expect(await heard('owner', { teamId: 'team', createdBy: 'maker' })).toBeUndefined()
})

const b64 = (bytes: number[] | Buffer) => Buffer.from(bytes).toString('base64')
const handshake = b64(Buffer.concat([Buffer.from('RFB 003.008\n'), Buffer.from([1, 1])]))
const key = b64([4, 1, 0, 0, 0, 0, 0, 65])
const update = b64([3, 0, 0, 0, 0, 0, 5, 0, 3, 20])

test('frames cross the tunnel both ways; input waits until the viewer holds the desktop', async () => {
  const toHost: string[] = []
  const toClient: string[] = []
  let closed: unknown[] | undefined
  const target = await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)
  const events = runtimeDesktopEvents(target, { bus, presence }) as Required<WSEvents>
  const ws = {
    send: (data: string) => toClient.push(data),
    close: (...args: unknown[]) => {
      closed = args
    },
  } as unknown as WSContext

  // The Box's end of the tunnel: it answers the open and echoes every frame back.
  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage

    if (message.t === 'open')
      void bus.publish(streamChannel(message.s), JSON.stringify({ t: 'opened', s: message.s }))
    if (message.t === 'data') {
      toHost.push(message.d)
      void bus.publish(
        streamChannel(message.s),
        JSON.stringify({ t: 'data', s: message.s, d: `echo:${message.d}` }),
      )
    }
  })
  events.onOpen(new Event('open'), ws)
  await Bun.sleep(20)
  expect(toHost).toEqual([
    JSON.stringify({ t: 'open', sessionId: 'chat', display: 2, viewer: 'owner' }),
  ])
  events.onMessage(new MessageEvent('message', { data: handshake }), ws)
  events.onMessage(new MessageEvent('message', { data: key }), ws)
  events.onMessage(new MessageEvent('message', { data: update }), ws)
  await Bun.sleep(20)
  // The key press never reached the host; the update request did.
  expect(toHost.slice(1)).toEqual([handshake, update])
  expect(toClient).toEqual([
    `echo:${JSON.stringify({ t: 'open', sessionId: 'chat', display: 2, viewer: 'owner' })}`,
    `echo:${handshake}`,
    `echo:${update}`,
  ])
  events.onMessage(new MessageEvent('message', { data: '{"t":"control","owner":"human"}' }), ws)
  events.onMessage(new MessageEvent('message', { data: key }), ws)
  await Bun.sleep(20)
  expect(toHost.slice(3)).toEqual(['{"t":"control","owner":"human"}', key])
  events.onMessage(new MessageEvent('message', { data: '{"t":"control","owner":"agent"}' }), ws)
  events.onMessage(new MessageEvent('message', { data: key }), ws)
  await Bun.sleep(20)
  expect(toHost).toHaveLength(6)
  events.onMessage(new MessageEvent('message', { data: 'x'.repeat(64 * 1024 + 1) }), ws)
  expect(closed).toEqual([1008, 'Invalid desktop frame'])
})

test('a viewer that asks for binary gets the host’s bytes as binary messages', async () => {
  const toClient: unknown[] = []
  const target = await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)
  const events = runtimeDesktopEvents(target, { bus, presence }) as Required<WSEvents>
  const ws = {
    url: new URL('https://nuphos.test/teams/team/runtime-desktop/chat/2?binary=1'),
    send: (data: unknown) => toClient.push(data),
    close: () => {},
  } as unknown as WSContext

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage

    if (message.t === 'open') {
      void bus.publish(streamChannel(message.s), JSON.stringify({ t: 'opened', s: message.s }))
      void bus.publish(
        streamChannel(message.s),
        JSON.stringify({ t: 'data', s: message.s, d: handshake }),
      )
    }
  })
  events.onOpen(new Event('open'), ws)
  await Bun.sleep(20)
  // The bus is shared, so an earlier test's host may answer the open too.
  expect(toClient[0]).toEqual(Buffer.concat([Buffer.from('RFB 003.008\n'), Buffer.from([1, 1])]))
  events.onClose(new CloseEvent('close'), ws)
})

test('bytes from a tunnel on this replica reach a binary viewer as they are, and a text viewer in base64', async () => {
  const replica = createLocalTunnelBus()
  const bytes = Buffer.from('RFB 003.008\n')
  const target = await runtimeDesktopTarget('team', 'owner', 'chat', '2', presence)

  // The Box's tunnel is held on this replica, so its bytes skip the bus.
  await replica.subscribe(holderChannel('owner', 'box'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage

    if (message.t !== 'open') return
    sendHere(replica, message.s, { t: 'opened', s: message.s })
    sendHere(replica, message.s, { t: 'data', s: message.s, d: bytes })
  })
  for (const [query, expected] of [
    ['?binary=1', bytes],
    ['', bytes.toString('base64')],
  ] as const) {
    const toClient: unknown[] = []
    const events = runtimeDesktopEvents(target, { bus: replica, presence }) as Required<WSEvents>
    const ws = {
      url: new URL(`https://nuphos.test/teams/team/runtime-desktop/chat/2${query}`),
      send: (data: unknown) => toClient.push(data),
      close: () => {},
    } as unknown as WSContext

    events.onOpen(new Event('open'), ws)
    await Bun.sleep(20)
    expect(toClient).toEqual([expected])
    events.onClose(new CloseEvent('close'), ws)
  }
})

test('a dock browser tab opens the Desktop’s browserView stream, naming the tab and page size', async () => {
  const opened: { purpose?: string; frame?: string }[] = []
  const target = {
    userId: 'owner',
    deviceId: 'box',
    teamId: 'team',
    sessionId: 'chat',
    display: 0,
    viewer: 'owner',
    tab: { id: 'tab-1', width: 390, height: 700 },
  }

  // Only a Desktop that says it serves browser tabs is asked.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, localBrowserView: true },
    seenAt: Date.now(),
  })
  const events = runtimeDesktopEvents(target, { bus, presence }) as Required<WSEvents>
  const ws = { send: () => {}, close: () => {} } as unknown as WSContext

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage & { purpose?: string; d?: string }

    if (message.t === 'open') {
      opened.push({ purpose: message.purpose })
      void bus.publish(streamChannel(message.s), JSON.stringify({ t: 'opened', s: message.s }))
    }
    if (message.t === 'data') opened.push({ frame: message.d })
  })
  events.onOpen(new Event('open'), ws)
  await Bun.sleep(20)
  // Another test's host may answer the open too; each frame is still this one.
  expect(opened[0]).toEqual({ purpose: 'browserView' })
  expect(new Set(opened.slice(1).map((entry) => entry.frame))).toEqual(
    new Set([
      JSON.stringify({ t: 'open', sessionId: 'chat', tab: 'tab-1', width: 390, height: 700 }),
    ]),
  )
  events.onClose(new CloseEvent('close'), ws)
})
