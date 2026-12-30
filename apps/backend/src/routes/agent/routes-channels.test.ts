import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePosthog } from '@/lib/test/doubles/posthog'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type * as agentDb from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'
import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'
import type { AuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId().toHexString()
const OTHER_TEAM = new ObjectId().toHexString()
const OWNER = 'owner-user'
const TEAMMATE = 'teammate-user'
const MEMBERS = [OWNER, TEAMMATE]

let viewer = OWNER
// The CLI token the request was signed with, as `requireAuth` sets it.
let token: CliTokenPrincipal | undefined
// The product events the routes captured.
let events: { event: string; distinctId?: string | null; properties?: unknown }[] = []
let memory = portabilityDb()
let appended: Parameters<typeof agentDb.appendConversationMessages>[0][] = []

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
// The in-memory store has no bulkWrite, so the transcript append is recorded, and its ids kept
// for the resend check.
useAgentDb({
  appendConversationMessages: async (data) => {
    appended.push(data)
    for (const message of data.messages)
      await memory.collection('agent_messages').insertOne({
        sessionId: data.sessionId,
        userId: data.userId,
        messageId: message.id,
      })

    return true
  },
})
usePosthog({
  capture: (event, options) => {
    events.push({ event, distinctId: options?.distinctId, properties: options?.properties })
  },
})
// The channels a Bot token's post woke, and as whose post.
let woke: [string, string | undefined][] = []
const channelChat = useChannelChat({
  wakeChannelAgents: async (channel, authorSessionId) => {
    woke.push([channel.sessionId, authorSessionId])
  },
})

// Agents whose owner's turn is running, and what was steered into it.
let running = new Set<string>()
let steers: { sessionId: string; text: string; senderId?: string }[] = []
// The chats each running turn answers, by its stream, as the shared store keeps them.
let answers = new Map<string, string[]>()
const streamOf = (sessionId: string) => (sessionId === 'agent-a' ? 's' : `s-${sessionId}`)
const runOf = (userId: string, sessionId: string) =>
  running.has(sessionId)
    ? { streamId: streamOf(sessionId), startedAt: null, actorUserId: userId, runtimeOwned: false }
    : null

useAgentRunStore({
  getActiveAgentRunForSession: async (userId, sessionId) => runOf(userId, sessionId),
  getActiveAgentRunsForSessions: async (sessions) =>
    sessions.map(({ userId, sessionId }) => {
      const run = runOf(userId, sessionId)

      return run ? { ...run, channelIds: answers.get(run.streamId) ?? [] } : null
    }),
  addRunChannels: async (_userId, streamId, channelIds) => {
    answers.set(streamId, [...(answers.get(streamId) ?? []), ...channelIds])
  },
})
useSessionExecutionState({
  steerConversationRuntime: async (conversation, steer) => {
    steers.push({
      sessionId: conversation.sessionId,
      text: steer.text,
      senderId: steer.metadata?.sender.id,
    })

    return steer.text
  },
})

useIdentity({
  getTeamMembership: async (userId, teamId) =>
    teamId === TEAM && MEMBERS.includes(userId) ? ({ role: 'MEMBER' } as never) : null,
  getTeamMembers: async () =>
    [
      { id: OWNER, name: 'Olive' },
      { id: TEAMMATE, name: 'Tom' },
    ] as never,
})

const { channelRoutes } = await import('./routes-channels')
const { conversationParticipantsRoutes } = await import('./routes-conversation-participants')
const { agentConversations, agentMessages } = await import('@/lib/agent/db')
const { authorizeThreadDelivery } = await import('@/lib/agent/thread-bridge')
const { channelNoticeSender, steerRunningTurn } = await import('@/lib/agent/channel-wake')
const { agentRuns } = await import('@/lib/agent/run-admission')
const { rememberRuntimeState } = await import('@/lib/claude-code-preview/runtime-state-store')
const app = new Hono<{ Variables: AuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', viewer)
  if (token) c.set('cliToken', token)
  await next()
})
app.route('/', channelRoutes.mount())
app.route('/', conversationParticipantsRoutes.mount())
app.onError(errorHandler)

function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const join = path.includes('?') ? '&' : '?'

  return app.request(`${path}${join}teamId=${TEAM}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function createChannel(title = 'Launch room') {
  const response = await send('POST', '/channels', { title })

  expect(response.status).toBe(201)

  return ((await response.json()) as { sessionId: string }).sessionId
}

async function seedAgent(sessionId: string, userId: string, extra: Record<string, unknown> = {}) {
  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId: TEAM,
    title: `${sessionId} title`,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    // A Bot: only a Bot joins a chat.
    avatar: '07-ada',
    ...extra,
  })
}

async function agentIds(channelId: string) {
  const response = await send('GET', `/conversations/${channelId}/agents`)
  const body = (await response.json()) as { agents: { sessionId: string }[] }

  return { status: response.status, ids: body.agents?.map((agent) => agent.sessionId) }
}

beforeEach(() => {
  viewer = OWNER
  token = undefined
  events = []
  memory = portabilityDb()
  appended = []
  running = new Set()
  steers = []
  answers = new Map()
})

describe('creating a channel', () => {
  test('is a private conversation that runs no agent', async () => {
    const channelId = await createChannel()
    const channel = await agentConversations().findOne({ sessionId: channelId })

    expect(channel).toMatchObject({
      kind: 'channel',
      userId: OWNER,
      teamId: TEAM,
      title: 'Launch room',
      generalAccess: 'none',
    })
    expect(channel?.agentRuntime).toBeUndefined()
  })

  test('may go unnamed', async () => {
    const response = await send('POST', '/channels', {})
    const { sessionId } = (await response.json()) as { sessionId: string }

    expect(response.status).toBe(201)
    expect(await agentConversations().findOne({ sessionId })).toMatchObject({ title: '' })
  })

  test("a group chat is marked as one; a Bot's 1:1 chat is not", async () => {
    const group = (await (await send('POST', '/channels', { group: true })).json()) as {
      sessionId: string
    }
    const chat = (await (await send('POST', '/channels', {})).json()) as { sessionId: string }

    expect((await agentConversations().findOne({ sessionId: group.sessionId }))?.group).toBe(true)
    expect(
      (await agentConversations().findOne({ sessionId: chat.sessionId }))?.group,
    ).toBeUndefined()
  })

  test('a named chat is marked a group, with or without the flag', async () => {
    const named = (await (await send('POST', '/channels', { title: 'Plain room' })).json()) as {
      sessionId: string
    }

    expect((await agentConversations().findOne({ sessionId: named.sessionId }))?.group).toBe(true)
  })

  test('takes a sealed name longer than one in words may be', async () => {
    const title = `sealed-for:name:e2e1.1.${'A'.repeat(300)}`

    expect((await send('POST', '/channels', { title })).status).toBe(201)
    expect((await send('POST', '/channels', { title: `${title} x` })).status).toBe(400)
  })

  test('needs a short title, if any, and a team the caller belongs to', async () => {
    expect((await send('POST', '/channels', { title: 'x'.repeat(201) })).status).toBe(400)
    viewer = 'outsider'
    expect((await send('POST', '/channels', { title: 'x' })).status).toBe(403)
  })
})

describe('agents in a channel', () => {
  test('the owner adds an agent they own, once', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    const response = await send('POST', `/conversations/${channelId}/agents`, {
      sessionId: 'agent-a',
    })

    expect(response.status).toBe(200)
    // Its presence is the presence tests' to check.
    expect(await response.json()).toMatchObject({
      agents: [
        {
          sessionId: 'agent-a',
          title: 'agent-a title',
          ownerId: OWNER,
          provider: 'claude-code',
          avatar: '07-ada',
        },
      ],
    })
  })

  test('a Task is not added, and stays a Task', async () => {
    const channelId = await createChannel()

    await seedAgent('task-a', OWNER)
    await agentConversations().updateOne({ sessionId: 'task-a' }, { $unset: { avatar: '' } })
    const response = await send('POST', `/conversations/${channelId}/agents`, {
      sessionId: 'task-a',
    })

    expect(response.status).toBe(409)
    expect((await agentIds(channelId)).ids).toEqual([])
    expect((await agentConversations().findOne({ sessionId: 'task-a' }))?.avatar).toBeUndefined()
  })

  test('only its owner can add an agent, not a manager of it', async () => {
    const channelId = await createChannel()

    await seedAgent('teammate-agent', TEAMMATE, { participantIds: [OWNER], managerIds: [OWNER] })
    expect(
      (await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'teammate-agent' }))
        .status,
    ).toBe(403)
  })

  test('a 1-on-1 Bot chat refuses another Bot (#7239)', async () => {
    const dm = await createChannel('')
    const group = 'group-chat'
    const add = (channelId: string, sessionId: string) =>
      send('POST', `/conversations/${channelId}/agents`, { sessionId })

    await seedAgent(group, OWNER, { kind: 'channel', group: true, avatar: undefined })
    await seedAgent('agent-a', OWNER)
    await seedAgent('agent-b', OWNER)
    expect((await add(dm, 'agent-a')).status).toBe(200)
    // Re-adding the same Bot stays idempotent.
    expect((await add(dm, 'agent-a')).status).toBe(200)
    running.add('agent-b')
    const refused = await add(dm, 'agent-b')

    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: { code: 'not_shareable' } })
    expect((await agentIds(dm)).ids).toEqual(['agent-a'])
    expect(steers).toEqual([])

    // A group chat with one Bot still accepts another.
    expect((await add(group, 'agent-a')).status).toBe(200)
    expect((await add(group, 'agent-b')).status).toBe(200)
    expect((await agentIds(group)).ids).toEqual(['agent-a', 'agent-b'])
  })

  test('anyone who can post brings in a teammate’s public Bot (#5683)', async () => {
    const channelId = await createChannel()

    await seedAgent('teammate-public', TEAMMATE, { public: true })
    const response = await send('POST', `/conversations/${channelId}/agents`, {
      sessionId: 'teammate-public',
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ agents: [{ sessionId: 'teammate-public' }] })
    // A guest here: its owner is not in this chat, so it answers only while public.
    expect((await agentConversations().findOne({ sessionId: channelId }))?.guestAgentIds).toEqual([
      'teammate-public',
    ])
    // Made private again, it is its owner's to bring in once more.
    await seedAgent('teammate-private', TEAMMATE)
    expect(
      (await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'teammate-private' }))
        .status,
    ).toBe(403)
  })

  test('a member who can post brings in their own agent', async () => {
    const channelId = await createChannel()

    await seedAgent('teammate-agent', TEAMMATE)
    viewer = TEAMMATE
    // Not in the channel yet: no way in for their agent either.
    expect(
      (await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'teammate-agent' }))
        .status,
    ).toBe(403)
    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { participantIds: [TEAMMATE] } },
    )
    const response = await send('POST', `/conversations/${channelId}/agents`, {
      sessionId: 'teammate-agent',
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ agents: [{ sessionId: 'teammate-agent' }] })
  })

  test('only an agent conversation of the same team can join', async () => {
    const channelId = await createChannel()

    await seedAgent('elsewhere', OWNER, { teamId: OTHER_TEAM })
    await seedAgent('other-channel', OWNER, { kind: 'channel' })
    for (const sessionId of ['elsewhere', 'other-channel', 'missing']) {
      expect((await send('POST', `/conversations/${channelId}/agents`, { sessionId })).status).toBe(
        404,
      )
    }
  })

  test('the agent’s owner can take it out of someone else’s channel', async () => {
    const channelId = await createChannel()

    await seedAgent('teammate-agent', TEAMMATE)
    // The channel stays private: its owner brought the agent in, its owner takes it out.
    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { agentSessionIds: ['teammate-agent'] } },
    )
    viewer = TEAMMATE
    expect((await agentIds(channelId)).status).toBe(404)
    const response = await send('DELETE', `/conversations/${channelId}/agents/teammate-agent`)

    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect((await agentConversations().findOne({ sessionId: channelId }))?.agentSessionIds).toEqual(
      [],
    )
  })

  // #6232: the channels that led its running turn are out of date, so the turn is told at once.
  test('a Bot whose turn is running is told it joined, once', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    running.add('agent-a')
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })

    expect(steers).toEqual([
      {
        sessionId: 'agent-a',
        text: `You were added to a Nuphos channel (channelId ${channelId}). channel_post now reaches the people there.`,
        senderId: 'nuphos:channel-membership',
      },
    ])
  })

  test('a Bot whose turn is running is told it left, once', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    running.add('agent-a')
    expect((await send('DELETE', `/conversations/${channelId}/agents/agent-a`)).status).toBe(204)
    expect((await send('DELETE', `/conversations/${channelId}/agents/agent-a`)).status).toBe(204)

    expect(steers).toEqual([
      {
        sessionId: 'agent-a',
        text: `You were removed from a Nuphos channel (channelId ${channelId}). You can no longer read or post there.`,
        senderId: 'nuphos:channel-membership',
      },
    ])
  })

  test('an idle Bot is not woken by joining or leaving: its next turn names its channels', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    await send('DELETE', `/conversations/${channelId}/agents/agent-a`)

    expect(steers).toEqual([])
  })

  test('removing needs a channel of the caller’s team', async () => {
    await seedAgent('agent-a', OWNER)
    await seedAgent('elsewhere', OWNER, { kind: 'channel', teamId: OTHER_TEAM })
    for (const channelId of ['agent-a', 'elsewhere', 'missing']) {
      expect((await send('DELETE', `/conversations/${channelId}/agents/agent-a`)).status).toBe(404)
    }
  })

  test('nobody else can take an agent out', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { generalAccess: 'reply', agentSessionIds: ['agent-a'] } },
    )
    viewer = TEAMMATE
    expect((await send('DELETE', `/conversations/${channelId}/agents/agent-a`)).status).toBe(403)
  })

  // What a member who does not own the Bot is given of it by the chat's listing.
  async function listedBot(channelId: string) {
    viewer = TEAMMATE
    const response = await send('GET', `/conversations/${channelId}/agents`)
    const body = (await response.json()) as { agents: Record<string, unknown>[] }

    viewer = OWNER

    return { status: response.status, bot: body.agents[0], text: JSON.stringify(body) }
  }

  test('a member is told the Bot is at work for the chat, and no more', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER, { claudeCodePreview: { openabSessionId: 'openab-a' } })
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    await send('POST', `/conversations/${channelId}/participants`, { userIds: [TEAMMATE] })
    expect((await listedBot(channelId)).bot).not.toHaveProperty('runtimeState')

    // The owner starts a turn in private: its words are about work the chat cannot read.
    running.add('agent-a')
    rememberRuntimeState(
      TEAM,
      'openab-a',
      {
        state: 'active',
        schemaVersion: 2,
        phase: 'plan',
        label: 'Drafting the offer for Northwind',
        tools: [{ id: 't', status: 'in_progress', description: 'Reading contract.pdf' } as never],
      },
      'agent-a',
    )
    answers.set('s', ['private-chat'])
    expect((await listedBot(channelId)).bot).not.toHaveProperty('runtimeState')

    // A member posts in the chat: the post is steered into the private turn.
    await agentMessages().insertOne({
      sessionId: channelId,
      userId: OWNER,
      index: 0,
      messageId: 'm0',
      role: 'user',
      parts: [{ type: 'text', text: 'Is the release out?' }],
      metadata: {
        version: 1,
        sender: { type: 'user', id: TEAMMATE, displayName: 'Tom' },
        source: 'nuphos',
        sentAt: new Date().toISOString(),
      },
    } as never)
    await agentConversations().updateOne({ sessionId: channelId }, { $set: { messageCount: 1 } })
    const [bot, channel] = await Promise.all(
      ['agent-a', channelId].map((sessionId) => agentConversations().findOne({ sessionId })),
    )

    expect(await steerRunningTurn(bot!, channel!, channelNoticeSender(TEAM, channel!, 'Tom'))).toBe(
      true,
    )
    expect(answers.get('s')).toEqual(['private-chat', channelId])
    const listed = await listedBot(channelId)

    expect(listed.status).toBe(200)
    expect(listed.bot?.runtimeState).toEqual({
      state: 'active',
      schemaVersion: 2,
      phase: 'working',
      channelIds: [channelId],
    })
    expect(listed.text).not.toMatch(/Northwind|contract|private-chat|Drafting|Reading/)

    // Held on a question, or over: the line goes.
    running.delete('agent-a')
    expect((await listedBot(channelId)).bot).not.toHaveProperty('runtimeState')
  })

  test('a turn this backend runs itself is read from its own channels', async () => {
    const channelId = await createChannel()
    const turn = { userId: OWNER, sessionId: 'agent-a', streamId: 'local', done: false }

    await seedAgent('agent-a', OWNER)
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'agent-a' })
    await send('POST', `/conversations/${channelId}/participants`, { userIds: [TEAMMATE] })
    try {
      agentRuns.set('local', { ...turn, createdAt: 1, channelIds: [channelId] } as never)
      expect((await listedBot(channelId)).bot?.runtimeState).toEqual({
        state: 'active',
        schemaVersion: 2,
        phase: 'working',
        channelIds: [channelId],
      })
      // The same turn is no news to a chat it does not answer.
      agentRuns.set('local', { ...turn, createdAt: 1, channelIds: ['elsewhere'] } as never)
      expect((await listedBot(channelId)).bot).not.toHaveProperty('runtimeState')
    } finally {
      agentRuns.delete('local')
    }
  })

  test('an ordinary conversation has no agents to list', async () => {
    await seedAgent('agent-a', OWNER)
    expect((await agentIds('agent-a')).status).toBe(404)
  })
})

describe('posting to a channel', () => {
  test('records the message with its sender and starts nothing', async () => {
    const channelId = await createChannel()
    const response = await send('POST', `/conversations/${channelId}/channel-messages`, {
      id: 'm1',
      text: ' hello ',
    })

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ id: 'm1' })
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      sessionId: channelId,
      userId: OWNER,
      teamId: TEAM,
      messages: [
        {
          id: 'm1',
          role: 'user',
          parts: [{ type: 'text', text: 'hello' }],
          metadata: { sender: { type: 'user', id: OWNER }, source: 'nuphos' },
        },
      ],
    })
  })

  test('a personal CLI token posts as its user, records cliTokenId, and wakes the channel', async () => {
    const channelId = await createChannel()

    token = { id: 'personal-tok-1', kind: 'personal', name: 'Laptop' }
    woke = []
    const response = await send('POST', `/conversations/${channelId}/channel-messages`, {
      id: 'm-personal',
      text: 'hello bot',
    })

    expect(response.status).toBe(201)
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      sessionId: channelId,
      userId: OWNER,
      teamId: TEAM,
      messages: [
        {
          id: 'm-personal',
          role: 'user',
          parts: [{ type: 'text', text: 'hello bot' }],
          metadata: {
            sender: { type: 'user', id: OWNER },
            source: 'nuphos',
            cliTokenId: 'personal-tok-1',
          },
        },
      ],
    })
    expect(woke).toEqual([[channelId, undefined]])
  })

  test('a teammate with reply access joins by speaking', async () => {
    const channelId = await createChannel()

    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { generalAccess: 'reply' } },
    )
    viewer = TEAMMATE
    expect(
      (await send('POST', `/conversations/${channelId}/channel-messages`, { text: 'hi' })).status,
    ).toBe(201)
    expect((await agentConversations().findOne({ sessionId: channelId }))?.participantIds).toEqual([
      TEAMMATE,
    ])
  })

  // A paste shows as a one-line chip, so nobody can see it is long (the old cap was 20,000).
  test('takes whatever length a Task chat takes, and stores it whole', async () => {
    const channelId = await createChannel()
    const path = `/conversations/${channelId}/channel-messages`
    const text = 'x'.repeat(1_000_000)

    expect((await send('POST', path, { text })).status).toBe(201)
    expect(appended).toMatchObject([{ messages: [{ parts: [{ type: 'text', text }] }] }])
    const refused = await send('POST', path, { text: 'x'.repeat(12_000_001) })

    expect(refused.status).toBe(413)
    expect(await refused.text()).toContain('message_too_large')
    expect(appended).toHaveLength(1)
  })

  test('takes reply access, a channel and some text', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    expect(
      (await send('POST', `/conversations/${channelId}/channel-messages`, { text: '' })).status,
    ).toBe(400)
    expect(
      (await send('POST', '/conversations/agent-a/channel-messages', { text: 'hi' })).status,
    ).toBe(404)
    viewer = TEAMMATE
    expect(
      (await send('POST', `/conversations/${channelId}/channel-messages`, { text: 'hi' })).status,
    ).toBe(403)
    expect(appended).toHaveLength(0)
  })
})

describe('posting in an end-to-end encrypted team', () => {
  const sealed = `e2e1.1.${'A'.repeat(59)}`
  const post = (channelId: string, body: unknown) =>
    send('POST', `/conversations/${channelId}/channel-messages`, body)

  test('takes sealed text, and neither unsealed text nor a file', async () => {
    const channelId = await createChannel()

    await memory
      .collection('teams')
      .insertOne({ _id: new ObjectId(TEAM), encryption: { state: 'on' } })
    for (const body of [{ text: 'typed' }, { upload: 'u1' }, { text: sealed, upload: 'u1' }]) {
      const response = await post(channelId, body)

      expect(response.status).toBe(409)
      expect(await response.text()).toContain('team_end_to_end_encrypted')
    }
    expect(appended).toHaveLength(0)
    expect((await post(channelId, { text: sealed })).status).toBe(201)
    expect(appended).toHaveLength(1)
  })

  test('holds a Bot token to the same rule', async () => {
    const channelId = await createChannel()

    await seedAgent('bot-a', OWNER, { avatar: 'x' })
    await send('POST', `/conversations/${channelId}/agents`, { sessionId: 'bot-a' })
    await memory
      .collection('teams')
      .insertOne({ _id: new ObjectId(TEAM), encryption: { state: 'on' } })
    token = { id: 't', kind: 'agent', name: 'Bot', teamId: TEAM, botSessionId: 'bot-a' }
    const before = appended.length
    const response = await post(channelId, { text: 'typed' })

    expect(response.status).toBe(409)
    expect(appended).toHaveLength(before)
  })
})

describe('capturing a person posting to a channel', () => {
  const post = (channelId: string, headers: Record<string, string> = {}) =>
    send('POST', `/conversations/${channelId}/channel-messages`, { text: 'secret plan' }, headers)

  test('a person in a group channel is captured once, with the app and no content', async () => {
    const channelId = (
      (await (await send('POST', '/channels', { group: true })).json()) as { sessionId: string }
    ).sessionId

    expect((await post(channelId, { 'x-atlas-client': 'nuphos-android/2.0.0' })).status).toBe(201)
    expect(events).toEqual([
      {
        event: 'user_interaction',
        distinctId: OWNER,
        properties: {
          surface: 'channel',
          platform: 'android',
          team_id: TEAM,
          channel_kind: 'group',
        },
      },
    ])
  })

  test('a 1:1 Bot chat says so, and a browser is the web platform', async () => {
    const chatId = ((await (await send('POST', '/channels', {})).json()) as { sessionId: string })
      .sessionId

    await post(chatId, { 'user-agent': 'Mozilla/5.0' })
    expect(events[0]?.properties).toEqual({
      surface: 'channel',
      platform: 'web',
      team_id: TEAM,
      channel_kind: 'bot_chat',
    })
  })

  test('a client resending the same id is captured once', async () => {
    const channelId = await createChannel()
    const resend = () =>
      send('POST', `/conversations/${channelId}/channel-messages`, { id: 'retry-1', text: 'hi' })

    expect((await resend()).status).toBe(201)
    expect((await resend()).status).toBe(201)
    expect(events).toHaveLength(1)
  })

  test('a Bot token and an agent token post as agents and are not captured', async () => {
    const channelId = await createChannel()

    await seedAgent('bot-a', OWNER)
    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { agentSessionIds: ['bot-a'] } },
    )
    token = { id: 't', kind: 'agent', name: 'Bot', teamId: TEAM, botSessionId: 'bot-a' }
    expect((await post(channelId)).status).toBe(201)
    token = { id: 't', kind: 'agent', name: 'Script', teamId: TEAM }
    expect((await post(channelId)).status).toBe(201)
    expect(events).toEqual([])
  })

  test('refused posts are not captured: empty text, no such channel, no reply access', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER)
    expect((await send('POST', `/conversations/${channelId}/channel-messages`, {})).status).toBe(
      400,
    )
    expect((await post('agent-a')).status).toBe(404)
    viewer = TEAMMATE
    expect((await post(channelId)).status).toBe(403)
    expect(events).toEqual([])
  })
})

describe("a Bot's token", () => {
  const botToken = (botSessionId = 'bot-a', teamId = TEAM): CliTokenPrincipal => ({
    id: 'token-1',
    kind: 'agent',
    name: 'Mac script',
    teamId,
    botSessionId,
  })

  async function botInChannel() {
    const channelId = await createChannel()

    await seedAgent('bot-a', OWNER)
    await agentConversations().updateOne(
      { sessionId: channelId },
      { $set: { agentSessionIds: ['bot-a'] } },
    )
    token = botToken()

    return channelId
  }

  test('posts as its Bot, with the token kept for audit, and wakes that channel now', async () => {
    const channelId = await botInChannel()

    // A turn the Bot is in still owes another channel its wake.
    await agentConversations().updateOne(
      { sessionId: 'bot-a' },
      { $set: { channelWakes: ['other-chat'] } },
    )
    woke = []
    const response = await send('POST', `/conversations/${channelId}/channel-messages`, {
      text: ' build is green ',
    })

    expect(response.status).toBe(201)
    expect(appended).toHaveLength(1)
    expect(appended[0]?.messages[0]).toMatchObject({
      id: ((await response.json()) as { id: string }).id,
      parts: [{ type: 'text', text: 'build is green' }],
      metadata: {
        sender: { type: 'agent', id: 'bot-a', displayName: 'bot-a title' },
        source: 'agent.thread',
        sourceSessionId: 'bot-a',
        cliTokenId: 'token-1',
      },
    })
    // This channel's other agents wake as for the Bot's own post; the rest waits for the turn end.
    expect(woke).toEqual([[channelId, 'bot-a']])
    expect((await agentConversations().findOne({ sessionId: 'bot-a' }))?.channelWakes).toEqual([
      'other-chat',
    ])
  })

  test('a script posts no more at once than its Bot can', async () => {
    const path = `/conversations/${await botInChannel()}/channel-messages`

    expect((await send('POST', path, { text: 'x'.repeat(20_000) })).status).toBe(201)
    expect((await send('POST', path, { text: 'x'.repeat(20_001) })).status).toBe(400)
    expect(appended).toHaveLength(1)
  })

  test('wakes no one when its Bot left the channel mid-post', async () => {
    const channelId = await botInChannel()

    channelChat({ postAsAgent: async () => undefined })
    woke = []
    expect(
      (await send('POST', `/conversations/${channelId}/channel-messages`, { text: 'hi' })).status,
    ).toBe(404)
    expect(woke).toEqual([])
  })

  test('reads the posts after an index, oldest first', async () => {
    const channelId = await botInChannel()
    const rows = memory.rows('agent_messages')

    for (const [index, text] of ['one', 'two', 'three'].entries())
      rows.push({
        sessionId: channelId,
        userId: OWNER,
        index,
        messageId: `m${String(index)}`,
        role: 'user',
        parts: [{ type: 'text', text }],
        metadata: {
          version: 1,
          sender: { type: 'user', id: TEAMMATE, displayName: 'Tom' },
          source: 'nuphos',
          sentAt: '2026-12-02T00:00:00.000Z',
        },
      })
    const read = async (query: string) =>
      (await send('GET', `/conversations/${channelId}/channel-messages${query}`)).json()

    expect(await read('?after=0')).toEqual({
      messages: [
        {
          index: 1,
          id: 'm1',
          sender: { type: 'user', id: TEAMMATE, name: 'Tom' },
          sentAt: '2026-12-02T00:00:00.000Z',
          text: 'two',
        },
        {
          index: 2,
          id: 'm2',
          sender: { type: 'user', id: TEAMMATE, name: 'Tom' },
          sentAt: '2026-12-02T00:00:00.000Z',
          text: 'three',
        },
      ],
      upTo: 2,
      more: false,
    })
    expect(await read('?after=2')).toEqual({ messages: [], upTo: 2, more: false })
    expect(await read('?after=')).toEqual(await read(''))
    expect((await send('GET', `/conversations/${channelId}/channel-messages?after=x`)).status).toBe(
      400,
    )
  })

  test("reaches only its Bot's channels, in its team", async () => {
    const other = 'other-chat'
    const refused = async (channelId: string) => {
      expect((await send('GET', `/conversations/${channelId}/channel-messages`)).status).toBe(404)
      expect(
        (await send('POST', `/conversations/${channelId}/channel-messages`, { text: 'hi' })).status,
      ).toBe(404)
    }

    await botInChannel()
    // Seeded, not created: the in-memory store makes one channel shell per test.
    await seedAgent(other, OWNER, { kind: 'channel', avatar: undefined })
    await refused(other)
    await refused('bot-a')
    // In another team's channel the Bot is still not reachable by this token.
    await agentConversations().updateOne(
      { sessionId: other },
      { $set: { teamId: OTHER_TEAM, agentSessionIds: ['bot-a'] } },
    )
    await refused(other)
    expect(appended).toHaveLength(0)
  })

  test('is refused once its Bot is archived, a Task again, or not its own', async () => {
    const channelId = await botInChannel()
    const refused = async () => {
      expect((await send('GET', `/conversations/${channelId}/channel-messages`)).status).toBe(403)
      expect(
        (await send('POST', `/conversations/${channelId}/channel-messages`, { text: 'hi' })).status,
      ).toBe(403)
    }

    // A token from another team, or held by someone else, is not this Bot's.
    token = botToken('bot-a', OTHER_TEAM)
    await refused()
    token = botToken()
    viewer = TEAMMATE
    await refused()
    viewer = OWNER
    await agentConversations().updateOne(
      { sessionId: 'bot-a' },
      { $set: { archivedAt: new Date() } },
    )
    await refused()
    await agentConversations().updateOne(
      { sessionId: 'bot-a' },
      { $unset: { archivedAt: '', avatar: '' } },
    )
    await refused()
    expect(appended).toHaveLength(0)
  })

  test('only a Bot token reads a channel here', async () => {
    const channelId = await botInChannel()

    token = undefined
    expect((await send('GET', `/conversations/${channelId}/channel-messages`)).status).toBe(403)
  })
})

describe('a channel never runs a turn', () => {
  test('send_message_to_thread refuses a channel target', async () => {
    const channelId = await createChannel()

    await seedAgent('agent-a', OWNER, { credentialAccess: { mode: 'all' } })
    await expect(
      authorizeThreadDelivery({
        userId: OWNER,
        teamId: TEAM,
        sessionId: 'agent-a',
        locale: 'en-US',
        targetSessionId: channelId,
      }),
    ).rejects.toThrow('A channel has no agent of its own to message.')
  })
})

test('the Inbox lists channels that @mention the viewer, and no others', async () => {
  const channelId = await createChannel()

  await agentConversations().updateOne(
    { sessionId: channelId },
    {
      $set: {
        participantIds: [TEAMMATE],
        'mentions.teammate-user': { messageId: 'm1', at: new Date() },
      },
    },
  )
  await memory.rows('agent_messages').push({
    sessionId: channelId,
    userId: OWNER,
    index: 0,
    messageId: 'm1',
    role: 'user',
    parts: [{ type: 'text', text: '@teammate-user name look' }],
  })
  viewer = TEAMMATE
  const mine = (await (await send('GET', '/channels/mentions')).json()) as { mentions: unknown[] }

  expect(mine.mentions).toMatchObject([
    { channelId, messageId: 'm1', text: '@teammate-user name look' },
  ])
  viewer = OWNER
  expect(await (await send('GET', '/channels/mentions')).json()).toEqual({ mentions: [] })
})

test('the Inbox calls an unnamed chat by everyone but the viewer', async () => {
  const channelId = await createChannel('')

  await agentConversations().updateOne(
    { sessionId: channelId },
    {
      $set: {
        participantIds: [TEAMMATE],
        'mentions.teammate-user': { messageId: 'm1', at: new Date() },
      },
    },
  )
  await memory.rows('agent_messages').push({
    sessionId: channelId,
    userId: OWNER,
    index: 0,
    messageId: 'm1',
    role: 'user',
    parts: [{ type: 'text', text: '@teammate-user look' }],
  })
  viewer = TEAMMATE
  const mine = (await (await send('GET', '/channels/mentions')).json()) as { mentions: unknown[] }

  expect(mine.mentions).toMatchObject([{ channelId, title: 'Olive' }])
})
