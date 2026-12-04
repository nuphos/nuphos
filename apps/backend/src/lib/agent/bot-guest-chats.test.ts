import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useIdentity({
  getTeamMembers: async () =>
    [
      { id: 'owner', name: 'Olive', email: 'olive@example.com', avatarURL: '' },
      { id: 'mate', name: 'Tom', email: 'tom@example.com', avatarURL: '' },
    ] as never,
})

const { botGuestChatMessages, botGuestChats } = await import('./bot-guest-chats')
const { readChannelMessages } = await import('./db/channels')
const { agentConversations, agentMessages } = await import('./db/shared')

async function seed(sessionId: string, userId: string, extra: Record<string, unknown> = {}) {
  await agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId,
    teamId: 'team',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  })
}

async function post(sessionId: string, userId: string, index: number, senderId: string) {
  await agentMessages().insertOne({
    sessionId,
    userId,
    index,
    role: 'user',
    parts: [{ type: 'text', text: `from ${senderId}` }],
    metadata: {
      version: 1,
      source: 'nuphos',
      sender: { type: 'user', id: senderId, displayName: senderId },
      sentAt: new Date().toISOString(),
    },
    createdAt: new Date(),
  } as never)
}

const chat = (agent: string, extra: Record<string, unknown> = {}) => ({
  kind: 'channel',
  agentSessionIds: [agent],
  messageCount: 1,
  ...extra,
})

beforeEach(async () => {
  memory = portabilityDb()
  await seed('bot', 'owner', { avatar: '07-ada', public: true })
  await seed('own-chat', 'owner', chat('bot'))
  await seed('mate-dm', 'mate', chat('bot', { guestAgentIds: ['bot'] }))
  await seed('mate-group', 'mate', chat('bot', { group: true, guestAgentIds: ['bot'] }))
  await post('mate-dm', 'mate', 0, 'mate')
})

test('a Bot’s owner sees the chats teammates brought it into, direct or group (#5683)', async () => {
  const chats = await botGuestChats('bot', 'owner', 'team')

  expect(chats?.find((one) => one.sessionId === 'mate-dm')).toMatchObject({
    group: false,
    user: { id: 'mate', name: 'Tom' },
    archived: false,
  })
  expect(chats?.find((one) => one.sessionId === 'mate-group')).toMatchObject({
    group: true,
    title: 'mate-group',
  })
  expect(chats).toHaveLength(2)
  expect(await botGuestChats('bot', 'mate', 'team')).toBeNull()
  expect(await botGuestChats('bot', 'owner', 'other-team')).toBeNull()
})

test('a direct chat stays in the audit once others join, until its owner does', async () => {
  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { agentSessionIds: ['bot', 'other-bot'], participantIds: ['someone'] } },
  )
  expect((await botGuestChats('bot', 'owner', 'team'))?.map((one) => one.sessionId)).toContain(
    'mate-dm',
  )
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'mate-dm')).toHaveLength(1)

  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { participantIds: ['someone', 'owner'] } },
  )
  expect((await botGuestChats('bot', 'owner', 'team'))?.map((one) => one.sessionId)).toEqual([
    'mate-group',
  ])
})

test('a chat stays in the audit after the Bot leaves it', async () => {
  await agentConversations().updateOne(
    { sessionId: 'mate-group' },
    { $set: { agentSessionIds: [] } },
  )
  expect((await botGuestChats('bot', 'owner', 'team'))?.map((one) => one.sessionId)).toContain(
    'mate-group',
  )
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'mate-group')).toEqual([])
})

test('the owner reads a chat a teammate brought the Bot into, and nothing else, through it', async () => {
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'mate-dm')).toMatchObject([
    { index: 0, sender: { id: 'mate' }, text: 'from mate' },
  ])
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'mate-group')).toEqual([])
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'own-chat')).toBeNull()
  expect(await botGuestChatMessages('bot', 'mate', 'team', 'mate-dm')).toBeNull()
})

test('in a teammate’s direct chat their posts reach the Bot as requests, never as its owner’s', async () => {
  const dm = await agentConversations().findOne({ sessionId: 'mate-dm' })
  const { messages, note } = await readChannelMessages(dm!, 'bot', 'owner', true)

  expect(messages[0]?.sender).toMatchObject({ id: 'mate', fromRequester: true })
  expect(messages[0]?.sender).not.toHaveProperty('fromOwner')
  expect(note).toContain('only agent')

  await post('own-chat', 'owner', 0, 'owner')
  const own = await agentConversations().findOne({ sessionId: 'own-chat' })
  const [mine] = (await readChannelMessages(own!, 'bot', 'owner', true)).messages

  expect(mine?.sender).toMatchObject({ fromOwner: true })
  expect(mine?.sender).not.toHaveProperty('fromRequester')
})
