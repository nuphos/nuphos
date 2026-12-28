import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'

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
      {
        id: 'mate',
        name: 'Tom',
        email: 'tom@example.com',
        avatarURL: 'https://lh3.googleusercontent.com/a/tom',
      },
    ] as never,
})

const { botGuestChatMessages, botGuestChats } = await import('./bot-guest-chats')
const { addChannelAgent, readChannelMessages, removeChannelAgent } = await import('./db/channels')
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

async function post(
  sessionId: string,
  userId: string,
  index: number,
  senderId: string,
  type = 'user',
) {
  await agentMessages().insertOne({
    sessionId,
    userId,
    index,
    role: 'user',
    parts: [{ type: 'text', text: `from ${senderId}` }],
    metadata: {
      version: 1,
      // A Bot posts from its own session.
      ...(type === 'agent'
        ? { source: 'agent.thread', sourceSessionId: senderId }
        : { source: 'nuphos' }),
      sender: { type, id: senderId, displayName: senderId },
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

const at = (minute: number) => setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, minute)))
const audited = async () =>
  (await botGuestChats('bot', 'owner', 'team'))?.map((one) => one.sessionId).sort()
const readable = async (chatId: string) => {
  const messages = await botGuestChatMessages('bot', 'owner', 'team', chatId)

  return messages && messages.map((one) => one.text)
}

beforeEach(async () => {
  memory = portabilityDb()
  at(0)
  await seed('bot', 'owner', { avatar: '07-ada', public: true })
  await seed('own-chat', 'owner', chat('bot'))
  await seed('mate-dm', 'mate', chat('bot', { agentSessionIds: [] }))
  await seed('mate-group', 'mate', chat('bot', { agentSessionIds: [], group: true }))
  await post('mate-group', 'mate', 0, 'before')
  at(1)
  await addChannelAgent('mate-dm', 'bot', 'mate')
  await addChannelAgent('mate-group', 'bot', 'mate')
  at(2)
  await post('mate-dm', 'mate', 0, 'mate')
  await post('mate-group', 'mate', 1, 'during')
})
afterEach(() => {
  setSystemTime()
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

test('the owner reads, on either Bot’s page, the Bot DM of their own two Bots', async () => {
  await seed('bot-2', 'owner', { avatar: '09-ada', public: true })
  await seed('pair-dm', 'owner', chat('bot', { messageCount: 1, botToBot: true }))
  await addChannelAgent('pair-dm', 'bot-2', 'owner')
  await post('pair-dm', 'owner', 0, 'bot')

  const own = (await botGuestChats('bot', 'owner', 'team'))?.find(
    (one) => one.sessionId === 'pair-dm',
  )

  expect(own).toMatchObject({ own: true, botToBot: true, bots: ['bot', 'bot-2'] })
  expect(
    (await botGuestChats('bot-2', 'owner', 'team'))?.some((one) => one.sessionId === 'pair-dm'),
  ).toBe(true)
  expect(await readable('pair-dm')).toEqual(['from bot'])
})

test('the owner also reads, whole, the chats their Bot opened with a teammate’s Bot', async () => {
  await seed('mate-bot', 'mate', { avatar: '08-ada', public: true })
  await seed('bot-dm', 'owner', chat('bot', { messageCount: 2, botToBot: true }))
  await addChannelAgent('bot-dm', 'mate-bot', 'owner')
  await post('bot-dm', 'owner', 0, 'bot')
  await post('bot-dm', 'owner', 1, 'mate-bot')
  // A group they named, and their own chat with their Bot to which a teammate's Bot was added,
  // are not Bot-to-Bot chats.
  await seed('bot-group', 'owner', chat('bot', { group: true }))
  await addChannelAgent('bot-group', 'mate-bot', 'owner')
  await seed('bot-with-two', 'owner', chat('bot'))
  await addChannelAgent('bot-with-two', 'mate-bot', 'owner')

  const chats = await botGuestChats('bot', 'owner', 'team')

  expect(chats?.find((one) => one.sessionId === 'bot-dm')).toMatchObject({
    own: true,
    group: false,
    botToBot: true,
    bots: ['bot', 'mate-bot'],
  })
  expect(chats?.some((one) => one.sessionId === 'bot-group')).toBe(false)
  expect(chats?.some((one) => one.sessionId === 'bot-with-two')).toBe(false)
  expect(chats?.some((one) => one.sessionId === 'own-chat')).toBe(false)
  expect(await readable('bot-dm')).toEqual(['from bot', 'from mate-bot'])
  // The teammate sees the same chat as one their Bot was brought into.
  expect(
    (await botGuestChats('mate-bot', 'mate', 'team'))?.find((one) => one.sessionId === 'bot-dm'),
  ).toMatchObject({ own: false, bots: ['bot', 'mate-bot'] })
})

test('a Bot-to-Bot chat reads as one only while it holds just the two Bots (#7440)', async () => {
  await seed('mate-bot', 'mate', { avatar: '08-ada', public: true })
  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { botToBot: true, participantIds: ['mate'] } },
  )
  await addChannelAgent('mate-dm', 'mate-bot', 'mate')
  const mine = async () =>
    (await botGuestChats('bot', 'owner', 'team'))?.find((one) => one.sessionId === 'mate-dm')

  expect(await mine()).toMatchObject({ botToBot: true, bots: ['bot', 'mate-bot'] })
  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { participantIds: ['mate', 'owner2'] } },
  )
  expect(await mine()).toMatchObject({ botToBot: false, bots: [] })
})

test('a chat stays in the audit once others join, until its owner does', async () => {
  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { agentSessionIds: ['bot', 'other-bot'], participantIds: ['someone'] } },
  )
  expect(await audited()).toEqual(['mate-dm', 'mate-group'])
  expect(await readable('mate-dm')).toEqual(['from mate'])

  await agentConversations().updateOne(
    { sessionId: 'mate-dm' },
    { $set: { participantIds: ['someone', 'owner'] } },
  )
  expect(await audited()).toEqual(['mate-group'])
  expect(await readable('mate-dm')).toBeNull()
})

test('the owner reads only what was posted while the Bot was in the chat', async () => {
  // Nothing from before it came.
  expect(await readable('mate-group')).toEqual(['from during'])

  at(3)
  await removeChannelAgent('mate-group', 'bot')
  at(4)
  await post('mate-group', 'mate', 2, 'after')
  await agentConversations().updateOne(
    { sessionId: 'mate-group' },
    { $set: { lastActiveAt: new Date() } },
  )
  const group = await agentConversations().findOne({ sessionId: 'mate-group' })

  // Nothing from after it was removed, not even when, and no longer a guest there.
  expect(await readable('mate-group')).toEqual(['from during'])
  expect(group?.guestAgentIds).toEqual([])
  expect(
    (await botGuestChats('bot', 'owner', 'team'))?.find((one) => one.sessionId === 'mate-group')
      ?.lastActiveAt,
  ).toBe(new Date(Date.UTC(2026, 0, 1, 0, 3)).toISOString())

  // Brought back, it opens a new span.
  at(5)
  await addChannelAgent('mate-group', 'bot', 'mate')
  at(6)
  await post('mate-group', 'mate', 3, 'again')
  expect(await readable('mate-group')).toEqual(['from during', 'from again'])
})

test('the owner reads a chat a teammate brought the Bot into, and nothing else, through it', async () => {
  expect(await botGuestChatMessages('bot', 'owner', 'team', 'mate-dm')).toMatchObject([
    { index: 0, sender: { id: 'mate' }, text: 'from mate' },
  ])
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

test('in a teammate’s direct chat their own Bot’s posts reach the guest Bot as requests too', async () => {
  await seed('mate-bot', 'mate', { avatar: '08-ada' })
  await addChannelAgent('mate-dm', 'mate-bot', 'mate')
  const agentPost = (id: string, index: number) =>
    agentMessages().insertOne({
      sessionId: 'mate-dm',
      userId: 'mate',
      index,
      role: 'user',
      parts: [{ type: 'text', text: `from ${id}` }],
      metadata: {
        version: 1,
        source: 'agent.thread',
        sourceSessionId: id,
        sender: { type: 'agent', id, displayName: id },
        sentAt: new Date().toISOString(),
      },
      createdAt: new Date(),
    } as never)

  await agentPost('mate-bot', 1)
  await agentPost('bot', 2)
  const dm = await agentConversations().findOne({ sessionId: 'mate-dm' })
  const { messages } = await readChannelMessages(dm!, 'bot', 'owner', true)

  expect(messages.find((one) => one.sender?.id === 'mate-bot')?.sender).toMatchObject({
    fromRequester: true,
  })
  // The guest Bot's own words are never a request to itself.
  expect(messages.find((one) => one.sender?.id === 'bot')?.sender).not.toHaveProperty(
    'fromRequester',
  )
})

test('a later member’s own Bot in a direct chat is not the opener’s Bot', async () => {
  await seed('carol-bot', 'carol', { avatar: '08-ada' })
  await addChannelAgent('mate-dm', 'carol-bot', 'carol')
  await agentMessages().insertOne({
    sessionId: 'mate-dm',
    userId: 'carol',
    index: 1,
    role: 'user',
    parts: [{ type: 'text', text: 'from carol-bot' }],
    metadata: {
      version: 1,
      source: 'agent.thread',
      sourceSessionId: 'carol-bot',
      sender: { type: 'agent', id: 'carol-bot', displayName: 'carol-bot' },
      sentAt: new Date().toISOString(),
    },
    createdAt: new Date(),
  } as never)
  const dm = await agentConversations().findOne({ sessionId: 'mate-dm' })
  const { messages } = await readChannelMessages(dm!, 'bot', 'owner', true)

  expect(messages.find((one) => one.sender?.id === 'carol-bot')?.sender).not.toHaveProperty(
    'fromRequester',
  )
})

test('a chat over the cap keeps its newest messages, oldest first (#8252)', async () => {
  for (let index = 1; index <= 1000; index += 1) await post('mate-dm', 'mate', index, `m${index}`)

  const texts = await readable('mate-dm')

  expect(texts).toHaveLength(1000)
  expect(texts?.[0]).toBe('from m1')
  expect(texts?.at(-1)).toBe('from m1000')
})

test('each post names its sender with their face: a person’s photo, a Bot’s face and tint (#7293)', async () => {
  await seed('mate-bot', 'mate', { avatar: '09-frida', avatarBackground: 'sky' })
  await seed('mate-task', 'mate')
  at(3)
  await post('mate-dm', 'mate', 1, 'bot', 'agent')
  await post('mate-dm', 'mate', 2, 'mate-bot', 'agent')
  await post('mate-dm', 'mate', 3, 'mate-task', 'agent')
  await post('mate-dm', 'mate', 4, 'gone')

  expect(
    (await botGuestChatMessages('bot', 'owner', 'team', 'mate-dm'))?.map((one) => one.sender),
  ).toEqual([
    {
      type: 'user',
      id: 'mate',
      name: 'mate',
      avatarURL: 'https://lh3.googleusercontent.com/a/tom',
    },
    { type: 'agent', id: 'bot', name: 'bot', avatarURL: '', avatar: '07-ada' },
    {
      type: 'agent',
      id: 'mate-bot',
      name: 'mate-bot',
      avatarURL: '',
      avatar: '09-frida',
      avatarBackground: 'sky',
    },
    // With no picked face, the one its id derives, as in a chat.
    {
      type: 'agent',
      id: 'mate-task',
      name: 'mate-task',
      avatarURL: '',
      avatar: expect.stringMatching(/^\d{2}-/),
    },
    // Not in the team: no photo.
    { type: 'user', id: 'gone', name: 'gone', avatarURL: '' },
  ])
})
