import { beforeEach, describe, expect, test } from 'bun:test'

import { canReply, conversationAccess, readsConversation } from '@/lib/agent/db/access'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { createLocalTunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { holderChannel, streamChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useSelectedComputer } from '@/lib/test/doubles/selected-computer'

import { openRuntimeDesktop, runtimeDesktopTarget } from './runtime-desktop'
import { runtimeDesktopEvents } from './runtime-desktop-stream'

import type { HolderMessage, LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { WSContext, WSEvents } from 'hono/ws'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/runtime-desktop-invitee.test.ts

// A teammate who may reply in a conversation watches its desktops live; they take one over
// only while an open `computer` card names it. Nobody else, and no other session's display.

const runtimeId = localRuntimeId({ userId: 'owner', deviceId: 'box', provider: 'claude-code' })
const card = (overrides: Record<string, unknown> = {}) => ({
  id: 'nuphos-1',
  category: 'computer',
  question: 'Sign in',
  desktop: { deviceId: 'box', display: 2, title: 'Box · :2' },
  askedAt: new Date(),
  status: 'open',
  ...overrides,
})
// Two conversations of the same owner on one shared Box: `chat` holds :2, `other` holds :4.
// The teammate is invited to `chat` only; using the Box lets them reply in both.
const conversations: Record<string, Record<string, unknown>> = {}
// Who may use the Box. Whether that lets them reply is the real rule (conversationAccess).
let boxUsers: Set<string>

const replies = (found: Record<string, unknown>, viewer: string) =>
  canReply(conversationAccess(found as never, viewer, boxUsers.has(viewer)))

// As the database reads it: shared with them, or one they may reply in.
useAgentDb({
  getReadableConversation: (sessionId: string, viewer: string) => {
    const found = conversations[sessionId]

    return found && (readsConversation(found as never, viewer) || replies(found, viewer))
      ? found
      : null
  },
})
// Other computers selected for the conversation, by owner: the owner's Mac unless a test deselects it.
let selected: Record<string, string>

useConversationComputer({
  canReplyIn: (async (found: Record<string, unknown>, viewer: string) =>
    replies(found, viewer)) as never,
})
useSelectedComputer({
  selectedComputer: async (_found, deviceId) =>
    selected[deviceId] ? { userId: selected[deviceId], deviceId } : undefined,
})
useRuntimeCatalog({
  // The Box's runtime admits only its owner, as a local runtime does.
  requireRuntimeInstance: (async (_team: string, _runtime: string, user?: string) => {
    if (user !== 'owner') throw new Error('runtime not found')

    return { id: runtimeId, label: 'Box', status: 'active', kind: 'local', provider: 'claude-code' }
  }) as never,
})

// The Box itself: only its owner uses it unless a test shares it.
let device: Record<string, unknown>

useAgentDeviceStore({ getAgentDevice: (async () => device) as never })

const presence = createMemoryPresenceStore()
const status = {
  agents: {},
  desktops: [
    { display: 2, sessionId: 'chat' },
    { display: 4, sessionId: 'other' },
  ],
  desktopOpen: true,
} as unknown as LocalRuntimeStatus
const reach = (user: string, sessionId: string, display: string) =>
  runtimeDesktopTarget('team', user, sessionId, display, presence)
const conversation = (
  sessionId: string,
  inputRequests: unknown[] = [],
  more: Record<string, unknown> = {},
) => ({
  sessionId,
  userId: 'owner',
  teamId: 'team',
  runtimeId,
  generalAccess: 'none',
  participantIds: ['mate'],
  inputRequests,
  ...more,
})

beforeEach(async () => {
  conversations.chat = conversation('chat', [card()])
  conversations.other = conversation(
    'other',
    [card({ desktop: { deviceId: 'box', display: 4 } })],
    {
      participantIds: [],
    },
  )
  boxUsers = new Set(['mate'])
  selected = { mac: 'owner' }
  device = { userId: 'owner', deviceId: 'box', access: [] }
  await presence.claim('owner', 'box', 'conn')
  await presence.put('owner', 'box', { conn: 'conn', status, seenAt: Date.now() })
})

test('a teammate who may reply takes over the display an open computer card names', async () => {
  expect(await reach('mate', 'chat', '2')).toEqual({
    userId: 'owner',
    deviceId: 'box',
    teamId: 'team',
    sessionId: 'chat',
    display: 2,
    viewer: 'mate',
    invited: 'control',
  })
  expect('invited' in (await reach('owner', 'chat', '2'))).toBe(false)
})

test('with no open computer card for the display, a teammate who may reply only watches', async () => {
  // Answered (gone), another kind of question, or a card with no desktop.
  for (const requests of [[], [card({ category: 'approval' })], [card({ desktop: undefined })]]) {
    conversations.chat = conversation('chat', requests)
    expect((await reach('mate', 'chat', '2')).invited).toBe('view')
  }
  // The card names another display of the conversation, or the same number on another computer.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: {
      ...status,
      desktops: [...(status.desktops ?? []), { display: 3, sessionId: 'chat' }],
    },
    seenAt: Date.now(),
  })
  conversations.chat = conversation('chat', [card()])
  expect((await reach('mate', 'chat', '3')).invited).toBe('view')
  conversations.chat = conversation('chat', [card({ desktop: { deviceId: 'mac', display: 2 } })])
  expect((await reach('mate', 'chat', '2')).invited).toBe('view')
})

test('reading the conversation without replying lets nobody watch', async () => {
  // Invited, but without use of the Box the conversation runs on: they only read.
  boxUsers = new Set()
  await expect(reach('mate', 'chat', '2')).rejects.toThrow('not found')
  // Shared to the team to read, not invited, no use of the Box.
  conversations.chat = conversation('chat', [card()], { generalAccess: 'view', participantIds: [] })
  await expect(reach('mate', 'chat', '2')).rejects.toThrow('not found')
})

test('an archived conversation, or one of another team, lets nobody watch', async () => {
  conversations.chat = conversation('chat', [card()], { archivedAt: new Date() })
  await expect(reach('mate', 'chat', '2')).rejects.toThrow('not found')
  conversations.chat = conversation('chat', [card()], { teamId: 'elsewhere' })
  await expect(reach('mate', 'chat', '2')).rejects.toThrow('not found')
})

test("on a shared Box, a teammate reaches a session's display only through that session", async () => {
  // The other session's display through this conversation: the Box reports it as not this one's.
  await expect(reach('mate', 'chat', '4')).rejects.toThrow('not found')
  // A card naming the other session's display still does not make it this conversation's.
  conversations.chat = conversation('chat', [card({ desktop: { deviceId: 'box', display: 4 } })])
  await expect(reach('mate', 'chat', '4')).rejects.toThrow('not found')
  // The other conversation itself: using the Box, they reply there too, so through it they do.
  expect((await reach('mate', 'other', '4')).invited).toBe('control')
  boxUsers = new Set()
  await expect(reach('mate', 'other', '4')).rejects.toThrow('not found')
  // A display nobody holds.
  await expect(reach('mate', 'chat', '9')).rejects.toThrow('not found')
  // The owner still reaches both, each through its own conversation.
  expect((await reach('owner', 'other', '4')).sessionId).toBe('other')
})

test('a teammate cannot open a display; only the owner does', async () => {
  const open = async () => 2

  await expect(openRuntimeDesktop('team', 'mate', 'chat', { presence, open })).rejects.toThrow(
    'not found',
  )
  expect(await openRuntimeDesktop('team', 'owner', 'chat', { presence, open })).toEqual({
    display: 2,
  })
})

test('connecting reopens only for whoever may open by hand; a teammate holding the card does not', async () => {
  const opened: unknown[] = []
  const open = async (...args: unknown[]) => {
    opened.push(args)

    return 2
  }

  expect(
    (await runtimeDesktopTarget('team', 'mate', 'chat', '2', presence, undefined, open)).invited,
  ).toBe('control')
  // The host dropped the display: the teammate's connect does not bring it back.
  await presence.put('owner', 'box', {
    conn: 'conn',
    status: { ...status, desktops: [{ display: 4, sessionId: 'other' }] },
    seenAt: Date.now(),
  })
  await expect(
    runtimeDesktopTarget('team', 'mate', 'chat', '2', presence, undefined, open),
  ).rejects.toThrow('not found')
  expect(opened).toHaveLength(0)
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

/**
 * A teammate's stream whose rechecks answer `now()` (without it, the route's own check),
 * recording the control frames that reach the Box.
 */
const watch = async (user: string, now?: () => Promise<'view' | 'control' | undefined>) => {
  const bus = createLocalTunnelBus()
  const toHost: string[] = []
  const state = { checks: 0, closed: undefined as unknown[] | undefined, toHost }
  const events = runtimeDesktopEvents(await reach(user, 'chat', '2'), {
    bus,
    presence,
    recheckMs: 5,
    ...(now && {
      invitedNow: () => {
        state.checks++

        return now()
      },
    }),
  }) as Required<WSEvents>
  const ws = {
    send: () => {},
    close: (...args: unknown[]) => {
      // The first close is the one the client sees.
      state.closed ??= args
    },
  } as unknown as WSContext

  await bus.subscribe(holderChannel('owner', 'box'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage

    if (message.t === 'open')
      void bus.publish(streamChannel(message.s), JSON.stringify({ t: 'opened', s: message.s }))
    if (message.t === 'data' && message.d.startsWith('{"t":"control"')) toHost.push(message.d)
  })
  events.onOpen(new Event('open'), ws)
  await settle()
  const send = (data: string) => events.onMessage(new MessageEvent('message', { data }), ws)

  return { state, send, end: () => events.onClose(new CloseEvent('close'), ws) }
}
const human = '{"t":"control","owner":"human"}'
const agent = '{"t":"control","owner":"agent"}'

test('once the card is answered, the Box goes back to the agent and the teammate keeps watching', async () => {
  let now: 'view' | 'control' = 'control'
  const { state, send, end } = await watch('mate', async () => now)

  send(human)
  await settle()
  expect(state.toHost).toEqual([human])
  now = 'view'
  await settle()
  // Handed back by the server, the stream still open, and taking over again is refused.
  expect(state.toHost).toEqual([human, agent])
  expect(state.closed).toBeUndefined()
  send(human)
  await settle()
  expect(state.toHost).toEqual([human, agent, agent])
  end()
})

test('a Box shared with anyone else still hands over the display an open card names', async () => {
  device = { ...device, access: [{ teamId: 'team', everyone: true, userIds: [], managerIds: [] }] }
  const { state, send, end } = await watch('mate')

  send(human)
  await settle()
  expect(state.toHost).toEqual([human])
  expect(state.closed).toBeUndefined()
  expect((await reach('mate', 'chat', '2')).invited).toBe('control')
  end()
})

test("no longer able to reply, the teammate's stream ends; the owner's never rechecks", async () => {
  let now: 'view' | undefined = 'view'
  const mate = await watch('mate', async () => now)

  expect(mate.state.closed).toBeUndefined()
  now = undefined
  await settle()
  expect(mate.state.closed).toEqual([1008, 'The invitation ended'])
  mate.end()
  const owner = await watch('owner', async () => undefined)

  await settle()
  expect(owner.state).toMatchObject({ checks: 0, closed: undefined })
  owner.end()
})

test('the route rechecks the conversation itself: answered, they watch; unable to reply, it ends', async () => {
  const { state, send, end } = await watch('mate')

  send(human)
  await settle()
  conversations.chat = conversation('chat', [])
  await settle()
  expect(state.toHost).toEqual([human, agent])
  expect(state.closed).toBeUndefined()
  boxUsers = new Set()
  await settle()
  expect(state.closed).toEqual([1008, 'The invitation ended'])
  end()
})

test('a recheck that fails ends the stream', async () => {
  const { state, end } = await watch('mate', () =>
    Promise.reject(new Error('the database is down')),
  )

  await settle()
  expect(state.closed).toEqual([1008, 'The invitation ended'])
  end()
})

test('one recheck at a time, and one that never answers ends the stream', async () => {
  const { state, end } = await watch('mate', () => new Promise(() => {}))

  // The next interval finds the first check still out, then it counts as no invitation.
  await settle()
  expect(state.checks).toBe(1)
  expect(state.closed).toEqual([1008, 'The invitation ended'])
  end()
})

describe('a card for another computer with the same display number', () => {
  const onMac = (user: string) => runtimeDesktopTarget('team', user, 'chat', '2', presence, 'mac')

  beforeEach(async () => {
    // The Box holds :2 for the conversation, and so does the Mac the card hands over.
    conversations.chat = conversation('chat', [
      card({ desktop: { deviceId: 'mac', display: 2, title: 'MacBook' } }),
    ])
    await presence.claim('owner', 'mac', 'mac-conn')
    await presence.put('owner', 'mac', {
      conn: 'mac-conn',
      status: { ...status, desktops: [{ display: 2, sessionId: 'chat' }] },
      seenAt: Date.now(),
    })
  })

  test("streams the Mac's display, and the Box's own :2 stays the Box's", async () => {
    for (const user of ['owner', 'mate'])
      expect(await onMac(user)).toMatchObject({ deviceId: 'mac', display: 2, invited: 'control' })
    expect(await reach('owner', 'chat', '2')).toMatchObject({ deviceId: 'box', display: 2 })
    expect((await reach('mate', 'chat', '2')).invited).toBe('view')
  })

  test("a Task in the cloud, with no computer of its own, still streams the Mac's display", async () => {
    conversations.chat = conversation(
      'chat',
      [card({ desktop: { deviceId: 'mac', display: 2, title: 'MacBook' } })],
      { runtimeId: 'managed-1' },
    )
    for (const user of ['owner', 'mate'])
      expect(await onMac(user)).toMatchObject({ deviceId: 'mac', display: 2, invited: 'control' })
    await expect(reach('owner', 'chat', '2')).rejects.toThrow('not found')
  })

  test('nobody reaches the Mac once the card is answered or the Mac is deselected', async () => {
    conversations.chat = conversation('chat', [card()])
    for (const user of ['owner', 'mate']) await expect(onMac(user)).rejects.toThrow('not found')
    conversations.chat = conversation('chat', [
      card({ desktop: { deviceId: 'mac', display: 2, title: 'MacBook' } }),
    ])
    selected = {}
    for (const user of ['owner', 'mate']) await expect(onMac(user)).rejects.toThrow('not found')
  })
})
