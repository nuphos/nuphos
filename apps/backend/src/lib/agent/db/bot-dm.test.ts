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
  expect(found).toMatchObject({ scanned: 3, duplicatePairs: 1 })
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
