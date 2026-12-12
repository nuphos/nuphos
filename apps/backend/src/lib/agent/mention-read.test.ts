import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agentConversations, agentMessages, getConversationWithMessages } from './db'
import { inviteConversationParticipants } from './db/participants'
import { markConversationRead } from './db/read-state'
import { noteMentions } from './mentions'

import type { AgentConversation } from './db'
import type * as dbActual from '@/lib/db'

// Reading a conversation up to its latest activity clears the reader's @mention (#5812).

const TEAM = 'team'
let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useIdentity({
  getTeamMembers: async () =>
    [
      { id: 'owner', name: 'Owner' },
      { id: 'member', name: 'Member' },
      { id: 'amy', name: 'Amy' },
    ] as never,
})

/** A channel where the owner @mentioned the member in message m1, the second activity. */
beforeEach(async () => {
  memory = portabilityDb()
  await agentConversations().insertOne({
    sessionId: 'channel',
    userId: 'owner',
    teamId: TEAM,
    kind: 'channel',
    title: 'General',
    firstMessage: '',
    participantIds: ['member', 'amy'],
    activitySeq: 2,
    mentions: { member: { messageId: 'm1', at: new Date() } },
  } as never)
  await agentMessages().insertOne({
    sessionId: 'channel',
    userId: 'owner',
    index: 0,
    messageId: 'm1',
    role: 'user',
    parts: [{ type: 'text', text: '@Member look' }],
  } as never)
})

const channel = async () =>
  (await agentConversations().findOne({ sessionId: 'channel' })) as
    | (AgentConversation & {
        mentions?: Record<string, { messageId: string; by?: unknown }>
      })
    | null

test('reading up to the latest activity clears the reader’s mention', async () => {
  expect(await markConversationRead('channel', 'member', TEAM, 2)).toMatchObject({
    unread: false,
  })

  expect((await channel())?.mentions?.member).toBeUndefined()
})

test('reading only part of the activity keeps the mention', async () => {
  expect(await markConversationRead('channel', 'member', TEAM, 1)).toMatchObject({
    unread: true,
  })

  expect((await channel())?.mentions?.member).toMatchObject({ messageId: 'm1' })
})

test('one reader catching up leaves another’s mention alone', async () => {
  await agentConversations().updateOne(
    { sessionId: 'channel' },
    { $set: { 'mentions.amy': { messageId: 'm1', at: new Date() } } },
  )
  await markConversationRead('channel', 'member', TEAM, 2)

  expect((await channel())?.mentions?.amy).toMatchObject({ messageId: 'm1' })
})

test('the owner reading their own conversation clears their mention', async () => {
  await agentConversations().updateOne(
    { sessionId: 'channel' },
    { $set: { 'mentions.owner': { messageId: 'm1', at: new Date() } } },
  )
  await markConversationRead('channel', 'owner', TEAM, 2)

  expect((await channel())?.mentions?.owner).toBeUndefined()
  expect((await channel())?.mentions?.member).toMatchObject({ messageId: 'm1' })
})

test('in a shared agent conversation, a read never clears a mention written before its activity moves', async () => {
  // An agent conversation moves its activity when a turn ends, after the
  // participant's message wrote the mention, so the owner's marker is already
  // at the old activity and does not cover it.
  await agentConversations().insertOne({
    sessionId: 'task',
    userId: 'owner',
    teamId: TEAM,
    title: 'Plan',
    firstMessage: '',
    participantIds: ['member'],
    activitySeq: 3,
    readSeq: 3,
    mentions: { owner: { messageId: 'm9', at: new Date() } },
  } as never)

  expect(await markConversationRead('task', 'owner', TEAM, 3)).toMatchObject({ unread: false })
  const task = await agentConversations().findOne({ sessionId: 'task' })

  expect((task as { mentions?: Record<string, unknown> } | null)?.mentions?.owner).toMatchObject({
    messageId: 'm9',
  })
})

test('loading the transcript, as background probes do, never clears it', async () => {
  const loaded = await getConversationWithMessages('channel', 'member', TEAM, { tail: 1 })

  expect(loaded?.messages.map((message) => message.messageId)).toEqual(['m1'])
  expect((await channel())?.mentions?.member).toMatchObject({ messageId: 'm1' })
})

test('posting there still clears it', async () => {
  const conversation = (await channel())!

  await noteMentions({ ...conversation, teamId: TEAM }, {
    id: 'm2',
    text: 'on it',
    metadata: {
      sender: { type: 'user', id: 'member', displayName: 'Member' },
      sentAt: new Date().toISOString(),
    },
  } as never)

  expect((await channel())?.mentions?.member).toBeUndefined()
})

test('an invite entry is not cleared by reading', async () => {
  await agentConversations().updateOne(
    { sessionId: 'channel' },
    { $pull: { participantIds: 'amy' }, $unset: { 'mentions.amy': '' } },
  )
  await inviteConversationParticipants('channel', { id: 'owner', name: 'Owner' }, ['amy'])
  await markConversationRead('channel', 'amy', TEAM, 2)

  expect((await channel())?.mentions?.amy).toMatchObject({ by: { id: 'owner' } })
})

test('a reader without an entry, as when they could only be pushed, gets none', async () => {
  await markConversationRead('channel', 'amy', TEAM, 2)

  expect((await channel())?.mentions?.amy).toBeUndefined()
  expect((await channel())?.mentions?.member).toMatchObject({ messageId: 'm1' })
})
