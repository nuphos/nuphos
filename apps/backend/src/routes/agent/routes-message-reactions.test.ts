import '@/routes/agent'

import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agent } from './router'

import type { AgentConversation, AgentMessage } from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

const TEAM = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const OWNER = '111111111111111111111111'
const TEAMMATE = '222222222222222222222222'
const OUTSIDER = '333333333333333333333333'
const NAMES: Record<string, string> = { [OWNER]: 'Olive', [TEAMMATE]: 'Tom' }
let viewer = OWNER
let agentRun = false
let memory = portabilityDb()
let conversation: AgentConversation
// Everything that would make an agent run or a message land: none of it may happen.
let effects: string[] = []

useIdentity({
  authenticateToken: async () => ({ user: { id: viewer }, ...(agentRun ? { agentRun } : {}) }),
  getTeamMembership: async (userId) =>
    userId === OWNER || userId === TEAMMATE ? ({ role: 'MEMBER' } as never) : null,
  getNuphosUserById: async (id) => (NAMES[id] ? ({ id, name: NAMES[id] } as never) : null),
})
useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useAgentDb({
  getReadableConversation: async (id, _viewer, team) =>
    id === conversation.sessionId && team === TEAM ? conversation : null,
  appendConversationMessages: async () => {
    effects.push('appendConversationMessages')

    return true
  },
  bumpConversationActivity: async () => {
    effects.push('bumpConversationActivity')
  },
})
useChannelChat({
  wakeChannelAgents: async () => {
    effects.push('wakeChannelAgents')
  },
  postChannelMessage: async () => {
    effects.push('postChannelMessage')

    return undefined as never
  },
})
useConversationTurn({
  startConversationTurn: async () => {
    effects.push('startConversationTurn')

    return { status: 'started' as const, run: Promise.resolve(undefined) }
  },
})

const app = new Hono().route('/agent', agent)

app.onError(errorHandler)

function message(messageId: string, extra: Partial<AgentMessage> = {}): AgentMessage {
  return {
    sessionId: 'chat',
    userId: OWNER,
    messageId,
    index: 0,
    role: 'user',
    parts: [{ type: 'text', text: 'Ship the release notes?' }],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  }
}

beforeEach(() => {
  viewer = OWNER
  agentRun = false
  effects = []
  memory = portabilityDb()
  conversation = {
    sessionId: 'chat',
    userId: OWNER,
    teamId: TEAM,
    title: 'Release room',
    firstMessage: '',
    messageCount: 2,
    createdAt: new Date(),
    lastActiveAt: new Date('2026-12-01T00:00:00Z'),
    kind: 'channel',
    participantIds: [TEAMMATE],
    agentSessionIds: ['bot'],
    agentReadIndex: { bot: 0 },
    inputRequests: [
      {
        id: 'question-1',
        category: 'approval',
        question: 'Deploy the release?',
        askedAt: new Date('2026-12-01T00:00:00Z'),
        status: 'open',
      },
    ],
  }
  memory.rows('agent_conversations').push(conversation)
  memory.rows('agent_messages').push(
    message('m-person', {
      metadata: {
        version: 1,
        sender: { type: 'user', id: TEAMMATE, displayName: 'Tom' },
        source: 'nuphos',
        sentAt: '2026-12-01T00:00:00Z',
      },
    }),
    message('m-agent', { index: 1, role: 'assistant', parts: [{ type: 'text', text: 'Done.' }] }),
  )
})

function call(method: 'PUT' | 'DELETE' | 'POST', path: string, body: unknown = {}, team = TEAM) {
  return app.request(`/agent/conversations/chat/messages/${path}?teamId=${team}`, {
    method,
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const react = (messageId: string, emoji: string, method: 'PUT' | 'DELETE' = 'PUT') =>
  call(method, `${messageId}/reactions/${encodeURIComponent(emoji)}`)
const stored = (messageId: string) =>
  memory.rows('agent_messages').find((row) => row.messageId === messageId) as AgentMessage
const chat = () =>
  memory.rows('agent_conversations').find((row) => row.sessionId === 'chat') as AgentConversation

describe('a person reacts', () => {
  test('with an encoded emoji, shown under the message with who reacted', async () => {
    viewer = TEAMMATE
    expect((await react('m-person', '🧑‍💻')).status).toBe(200)
    viewer = OWNER
    expect((await react('m-person', '🧑‍💻')).status).toBe(200)

    expect(stored('m-person').reactions?.map((r) => [r.emoji, r.by])).toEqual([
      ['🧑‍💻', { type: 'user', id: TEAMMATE, name: 'Tom' }],
      ['🧑‍💻', { type: 'user', id: OWNER, name: 'Olive' }],
    ])
  })

  test('once per emoji, and removes only their own', async () => {
    await react('m-person', '👍')
    await react('m-person', '👍')
    viewer = TEAMMATE
    await react('m-person', '👍')
    await react('m-person', '👍', 'DELETE')

    expect(stored('m-person').reactions?.map((r) => r.by.id)).toEqual([OWNER])
  })

  test('to an agent’s message too', async () => {
    expect((await react('m-agent', '🎉')).status).toBe(200)
    expect(stored('m-agent').reactions).toHaveLength(1)
  })

  test('in person, not through a task acting for them', async () => {
    agentRun = true
    expect((await react('m-person', '👍')).status).toBe(403)
    expect((await react('m-person', '👍', 'DELETE')).status).toBe(403)
    expect(stored('m-person').reactions).toBeUndefined()
  })

  test('only with one emoji', async () => {
    for (const emoji of ['ok', '👍👍', '<b>'])
      expect((await react('m-person', emoji)).status).toBe(400)
    expect(stored('m-person').reactions).toBeUndefined()
  })

  test('only where they may reply', async () => {
    // Outside the team, the team scope itself does not verify.
    viewer = OUTSIDER
    expect([403, 409]).toContain((await react('m-person', '👍')).status)
    // A teammate who may only view the chat may not react in it.
    Object.assign(chat(), { participantIds: [], generalAccess: 'view' })
    viewer = TEAMMATE
    expect([403, 404]).toContain((await react('m-person', '👍')).status)
    expect(stored('m-person').reactions).toBeUndefined()
  })

  test('on a message that exists', async () => {
    expect((await react('missing', '👍')).status).toBe(404)
  })
})

describe('a reaction is not a message', () => {
  test('it wakes no agent, posts nothing, and leaves activity and read marks alone', async () => {
    const before = { ...chat() }

    viewer = TEAMMATE
    await react('m-person', '👀')
    await react('m-person', '👀', 'DELETE')

    expect(effects).toEqual([])
    const after = chat()

    expect(after.messageCount).toBe(before.messageCount)
    expect(after.lastActiveAt).toEqual(before.lastActiveAt)
    expect(after.agentReadIndex).toEqual({ bot: 0 })
    expect(after.channelWakes).toBeUndefined()
    expect(memory.rows('agent_messages')).toHaveLength(2)
    // Open views refetch on the transcript revision.
    expect(after.transcriptUpdatedAt).toBeInstanceOf(Date)
  })

  test('it approves nothing: an open question stays open', async () => {
    for (const emoji of ['✅', '👍', '🆗']) await react('m-person', emoji)

    expect(chat().inputRequests?.[0]).toMatchObject({ id: 'question-1', status: 'open' })
  })
})

describe('a reaction is not the rating', () => {
  test('a 👍 reaction leaves the rating unset, and a rating adds no reaction', async () => {
    await react('m-agent', '👍')
    expect(stored('m-agent').feedback).toBeUndefined()

    await react('m-agent', '👍', 'DELETE')
    expect((await call('POST', 'm-agent/feedback', { rating: 'up' })).status).toBe(200)
    expect(stored('m-agent')).toMatchObject({ feedback: { rating: 'up' }, reactions: [] })
  })

  test('a teammate may react but not rate', async () => {
    viewer = TEAMMATE
    expect((await react('m-agent', '👍')).status).toBe(200)
    expect((await call('POST', 'm-agent/feedback', { rating: 'up' })).status).toBe(403)
  })
})
