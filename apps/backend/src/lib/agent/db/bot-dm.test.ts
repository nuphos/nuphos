import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

const { findLegacyBotDms, markBotDms } = await import('../bot-dm-backfill')
const { findBotDm, isBotDm, isLegacyBotDm, openBotDm } = await import('./bot-dm')
const { agentConversations, agentMessages } = await import('./shared')

const seed = (sessionId: string, extra: Record<string, unknown> = {}) =>
  agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    kind: 'channel',
    agentSessionIds: ['a', 'b'],
    ...extra,
  } as never)
const speak = (sessionId: string, type: 'user' | 'agent') =>
  agentMessages().insertOne({
    sessionId,
    userId: 'owner',
    index: 0,
    role: 'user',
    parts: [],
    metadata: { version: 1, source: 'nuphos', sender: { type, id: 'x' }, sentAt: '' },
    createdAt: new Date(),
  } as never)
const get = (sessionId: string) => agentConversations().findOne({ sessionId })

beforeEach(() => {
  memory = portabilityDb()
})

test('a Bot DM is decided by who is in it, not by the marker alone', async () => {
  await seed('dm', { botToBot: true })
  await seed('three', { botToBot: true, agentSessionIds: ['a', 'b', 'c'] })
  await seed('with-person', { botToBot: true, participantIds: ['owner', 'person'] })
  await seed('group', { botToBot: true, group: true })
  await seed('slack', { botToBot: true, external: 'slack' })
  await seed('unmarked')

  const [dm, three, withPerson, group, slack, unmarked] = await Promise.all(
    ['dm', 'three', 'with-person', 'group', 'slack', 'unmarked'].map(get),
  )

  expect([dm, three, withPerson, group, slack, unmarked].map((chat) => isBotDm(chat!))).toEqual([
    true,
    false,
    false,
    false,
    false,
    false,
  ])
})

test('a chat from before the marker is a Bot DM only if no person spoke in it (#7234)', async () => {
  await seed('legacy')
  await speak('legacy', 'agent')
  await seed('own-chat')
  await speak('own-chat', 'user')

  expect(await isLegacyBotDm((await get('legacy'))!)).toBe(true)
  expect(await isLegacyBotDm((await get('own-chat'))!)).toBe(false)
})

test('the pair has one Bot DM in either order, an open one first', async () => {
  await seed('old', { archivedAt: new Date(), createdAt: new Date(1), botToBot: true })
  await seed('open', { createdAt: new Date(2), botToBot: true })
  await seed('other-pair', { agentSessionIds: ['a', 'c'], botToBot: true })

  expect((await findBotDm('team', ['b', 'a']))?.sessionId).toBe('open')
  expect((await findBotDm('team', ['a', 'b']))?.sessionId).toBe('open')
  expect(await findBotDm('other-team', ['a', 'b'])).toBeNull()
})

test('the backfill marks only legacy Bot DMs, reports without writing, and is idempotent', async () => {
  await seed('legacy')
  await seed('legacy-twin', { createdAt: new Date(0) })
  await seed('own-chat')
  await speak('own-chat', 'user')
  await seed('group', { group: true })
  await seed('marked', { botToBot: true })
  await seed('one-bot', { agentSessionIds: ['a'] })

  const found = await findLegacyBotDms()

  expect(found.legacy.toSorted((a, b) => a.localeCompare(b))).toEqual(['legacy', 'legacy-twin'])
  expect(found).toMatchObject({ scanned: 4, misgrouped: 0, duplicatePairs: 1 })
  expect((await get('legacy'))?.botToBot).toBeUndefined()
  expect(await markBotDms(found.legacy)).toBe(2)
  expect(await markBotDms(found.legacy)).toBe(0)
  expect((await findLegacyBotDms()).legacy).toEqual([])
  expect((await get('own-chat'))?.botToBot).toBeUndefined()
})

test('a message without a sender is a person speaking', async () => {
  await seed('bare')
  await agentMessages().insertOne({
    sessionId: 'bare',
    userId: 'owner',
    index: 0,
    role: 'user',
    parts: [],
    createdAt: new Date(),
  } as never)

  expect(await isLegacyBotDm((await get('bare'))!)).toBe(false)
})

test('opening the pair from either side gives the one record', async () => {
  const first = await openBotDm('team', 'owner', ['a', 'b'], 'a and b')
  const second = await openBotDm('team', 'other-owner', ['b', 'a'], 'b and a')

  expect(first.created).toBe(true)
  // Still without its Bots, so the caller adds them, whichever call made it.
  expect(second).toEqual({ sessionId: first.sessionId, created: true })
  expect((await get(first.sessionId))?.botToBot).toBe(true)
})

test('a record already holding the pair id, from another owner, is reused', async () => {
  const { sessionId } = await openBotDm('team', 'owner', ['a', 'b'], 'a and b')

  await agentConversations().deleteOne({ sessionId })
  await seed(sessionId, { userId: 'other-owner', agentSessionIds: ['b'] })

  expect(await openBotDm('team', 'owner', ['a', 'b'], 'a and b')).toEqual({
    sessionId,
    created: true,
  })
})

test('a chat that grew at the pair id is left alone; the pair gets its own', async () => {
  const { sessionId: derived } = await openBotDm('team', 'owner', ['a', 'b'], 'a and b')

  await agentConversations().deleteOne({ sessionId: derived })
  await seed(derived, { group: true })

  const opened = await openBotDm('team', 'owner', ['a', 'b'], 'a and b')

  expect(opened.created).toBe(true)
  expect(opened.sessionId).not.toBe(derived)
  expect((await get(derived))?.group).toBe(true)
})

test('the backfill repairs pre-#7473 misgrouped Bot DMs and leaves real group chats alone', async () => {
  await seed('misgrouped', { group: true })
  await speak('misgrouped', 'agent')
  // Agent-only timeline events (e.g. a failed reply) do not disqualify a Bot DM.
  await seed('misgrouped-failed', {
    group: true,
    agentSessionIds: ['a', 'c'],
    timelineEvents: [
      { kind: 'agent_reply_failed', at: new Date(), actorId: 'system', agentId: 'c' },
    ],
  })
  await speak('misgrouped-failed', 'agent')

  // Real user-created group chats that must never be touched:
  await seed('empty-group', { group: true })
  await seed('human-spoke', { group: true })
  await speak('human-spoke', 'agent')
  await speak('human-spoke', 'user')
  await seed('trigger-group', { group: true })
  await speak('trigger-group', 'agent')
  await agentMessages().insertOne({
    sessionId: 'trigger-group',
    userId: 'owner',
    index: 1,
    role: 'user',
    parts: [],
    metadata: {
      version: 1,
      source: 'nuphos',
      sender: { type: 'system', id: 'trigger:1' },
      sentAt: '',
    },
    createdAt: new Date(),
  } as never)
  await seed('bare-message', { group: true })
  await speak('bare-message', 'agent')
  await agentMessages().insertOne({
    sessionId: 'bare-message',
    userId: 'owner',
    index: 1,
    role: 'user',
    parts: [],
    createdAt: new Date(),
  } as never)
  await seed('with-photo', { group: true, groupPhoto: 'data:image/webp;base64,AA==' })
  await speak('with-photo', 'agent')
  await seed('imported', { group: true, instructions: 'Follow the runbook' })
  await speak('imported', 'agent')
  await seed('with-lead', { group: true, leadAgentSessionId: 'a' })
  await speak('with-lead', 'agent')
  await seed('renamed', { group: true, titleManuallySet: true })
  await speak('renamed', 'agent')
  await seed('team-shared', { group: true, generalAccess: 'view' })
  await speak('team-shared', 'agent')
  await seed('had-invite', {
    group: true,
    timelineEvents: [
      { kind: 'participant_invited', at: new Date(), actorId: 'owner', targetId: 'mate' },
    ],
  })
  await speak('had-invite', 'agent')
  await seed('with-teammate', { group: true, participantIds: ['owner', 'mate'] })
  await speak('with-teammate', 'agent')
  await seed('three-bots', { group: true, agentSessionIds: ['a', 'b', 'c'] })
  await speak('three-bots', 'agent')

  const found = await findLegacyBotDms()

  expect(found.legacy.toSorted((a, b) => a.localeCompare(b))).toEqual([
    'misgrouped',
    'misgrouped-failed',
  ])
  expect(found).toMatchObject({ misgrouped: 2, duplicatePairs: 0 })
  // Dry run writes nothing.
  expect((await get('misgrouped'))?.group).toBe(true)
  expect((await get('misgrouped'))?.botToBot).toBeUndefined()

  expect(await markBotDms(found.legacy)).toBe(2)
  const repaired = (await get('misgrouped'))!

  expect(repaired.botToBot).toBe(true)
  expect(repaired.group).toBeUndefined()
  expect(isBotDm(repaired)).toBe(true)

  // Every real group chat stayed untouched.
  for (const id of [
    'empty-group',
    'human-spoke',
    'trigger-group',
    'bare-message',
    'with-photo',
    'imported',
    'with-lead',
    'renamed',
    'team-shared',
    'had-invite',
    'with-teammate',
    'three-bots',
  ]) {
    expect((await get(id))?.group).toBe(true)
    expect((await get(id))?.botToBot).toBeUndefined()
  }

  // Idempotent on a second run.
  expect(await markBotDms(found.legacy)).toBe(0)
  expect((await findLegacyBotDms()).legacy).toEqual([])
})

test('the backfill respects an optional before cutoff for misgrouped group: true chats', async () => {
  const cutoff = new Date('2026-12-17T06:00:00Z')

  await seed('before-cutoff', { group: true, createdAt: new Date('2026-12-17T05:59:59Z') })
  await speak('before-cutoff', 'agent')
  await seed('after-cutoff', { group: true, createdAt: new Date('2026-12-17T06:00:00Z') })
  await speak('after-cutoff', 'agent')

  const found = await findLegacyBotDms({ before: cutoff })

  expect(found.legacy).toEqual(['before-cutoff'])
  expect(found.misgrouped).toBe(1)
  expect(await markBotDms(['before-cutoff', 'after-cutoff'], { before: cutoff })).toBe(1)
  expect((await get('before-cutoff'))?.botToBot).toBe(true)
  expect((await get('before-cutoff'))?.group).toBeUndefined()
  expect((await get('after-cutoff'))?.botToBot).toBeUndefined()
  expect((await get('after-cutoff'))?.group).toBe(true)
})
