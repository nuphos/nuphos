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

// A read sent for an on-screen conversation clears the reader's @mention (#5812).

const TEAM = 'team'
let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useIdentity({
  getTeamMembers: async () =>
    [
      { id: 'owner', name: 'Owner' },
      { id: 'member', name: 'Member' },
      { id: 'amy', name: 'Amy' },
      { id: 'outsider', name: 'Outsider' },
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

test('a channel member reading clears their mention', async () => {
  expect(await markConversationRead('channel', 'member', TEAM, 1)).toMatchObject({
    readSeq: 1,
  })

  expect((await channel())?.mentions?.member).toBeUndefined()
})

test('one reader reading leaves another’s mention alone', async () => {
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

/** The owner's private Task, shared with the member alone. */
async function sharedTask(mentioned: string) {
  await agentConversations().insertOne({
    sessionId: 'task',
    userId: 'owner',
    teamId: TEAM,
    title: 'Plan',
    firstMessage: '',
    generalAccess: 'none',
    participantIds: ['member'],
    activitySeq: 3,
    mentions: { [mentioned]: { messageId: 'm9', at: new Date() } },
  } as never)
}

const task = async () =>
  (await agentConversations().findOne({ sessionId: 'task' })) as
    (AgentConversation & { mentions?: Record<string, unknown>; memberReadSeq?: unknown }) | null

test('a participant in a shared Task, who keeps no marker there, still has the mention cleared', async () => {
  await sharedTask('member')

  // The marker stays the owner's alone, so the read itself is refused as before.
  expect(await markConversationRead('task', 'member', TEAM, 3)).toBeNull()
  expect((await task())?.mentions?.member).toBeUndefined()
  expect((await task())?.memberReadSeq).toBeUndefined()
})

test('someone who cannot read the conversation clears nothing', async () => {
  await sharedTask('outsider')

  expect(await markConversationRead('task', 'outsider', TEAM, 3)).toBeNull()
  expect((await task())?.mentions?.outsider).toMatchObject({ messageId: 'm9' })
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
