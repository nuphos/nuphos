import { beforeEach, describe, expect, test } from 'bun:test'

import { mintPrincipal, PersonActor } from '@/lib/identity/principal'
import { useDb } from '@/lib/test/doubles/db'

import { fullAccessFrom } from './start-mode'

const docs = new Map<string, Record<string, unknown>>()

useDb({
  db: () => ({
    collection: () => ({
      updateOne(
        filter: { conversationId: string; userId: string },
        update: { $setOnInsert?: Record<string, unknown>; $set?: Record<string, unknown> },
      ) {
        const key = `${filter.userId}:${filter.conversationId}`

        docs.set(key, { ...(docs.get(key) ?? update.$setOnInsert), ...update.$set })

        return Promise.resolve()
      },
      findOne(filter: { conversationId: string; userId: string }) {
        return Promise.resolve(docs.get(`${filter.userId}:${filter.conversationId}`) ?? null)
      },
    }),
  }),
})

const { getSessionBypass, setFullAccess, setThreadFullAccess, startMode } = await import('./store')
const person = (userId: string) => mintPrincipal('session', userId).person!
const conversation = { sessionId: 's', ownerUserId: 'owner' }

beforeEach(() => docs.clear())

describe('Full Access', () => {
  test('is the owner’s when the owner switches it, and says how they signed in', async () => {
    expect(await setFullAccess(conversation, person('owner'), true)).toBe(true)
    expect(await getSessionBypass('s', 'owner')).toBe(true)
    expect(docs.get('owner:s')).toMatchObject({ bypass: true, via: 'session' })
  })

  test('someone else’s switch leaves the owner’s as it was', async () => {
    expect(await setFullAccess(conversation, person('teammate'), true)).toBe(false)
    expect(await getSessionBypass('s', 'owner')).toBe(false)
    expect([...docs.keys()]).toEqual(['teammate:s'])

    await setFullAccess(conversation, person('owner'), true)
    await setFullAccess(conversation, person('teammate'), false)
    expect(await getSessionBypass('s', 'owner')).toBe(true)
  })

  test.each<[string, () => unknown]>([
    ['a user id', () => 'owner'],
    ['nothing', () => undefined],
    ['an object like it', () => ({ userId: 'owner', via: 'session' })],
    ['a copy', () => structuredClone(person('owner'))],
    ['its prototype', () => Object.create(PersonActor.prototype)],
    ['a wrapper', () => new Proxy(person('owner'), {})],
  ])('%s is not a person, whatever its type says', async (_what, forge) => {
    const forged = forge() as PersonActor

    await expect(setFullAccess(conversation, forged, true)).rejects.toThrow('Not a PersonActor')
    await expect(startMode('s', 'owner', { chosenBy: forged })).rejects.toThrow('Not a PersonActor')
    expect(docs.size).toBe(0)
  })
})

describe('a new conversation', () => {
  test('starts in Full Access when its person asks, and asks when anything else does', async () => {
    expect(await startMode('mine', 'me', fullAccessFrom(mintPrincipal('personal', 'me')))).toBe(
      true,
    )
    expect(docs.get('me:mine')).toMatchObject({ bypass: true, via: 'personal' })
    for (const kind of ['agent', 'bot', 'conversation', 'panel', 'device', 'system'] as const)
      expect(fullAccessFrom(mintPrincipal(kind, 'me'))).toBe('ask')
    expect(fullAccessFrom(undefined)).toBe('ask')
    expect(await startMode('its', 'me', 'ask')).toBe(false)
    expect(await getSessionBypass('its', 'me')).toBe(false)
  })

  test('is not started in Full Access by someone who does not own it', async () => {
    const start = startMode('s', 'owner', fullAccessFrom(mintPrincipal('session', 'teammate')))

    await expect(start).rejects.toThrow('their own conversation')
    expect(docs.size).toBe(0)
  })

  test('takes the mode of the conversation that makes it', async () => {
    expect(await startMode('a', 'me', { sameAs: 'maker' })).toBe(false)
    await setFullAccess({ sessionId: 'maker', ownerUserId: 'me' }, person('me'), true)
    expect(await startMode('b', 'me', { sameAs: 'maker' })).toBe(true)
  })
})

test('a conversation gives a thread Full Access only when it has it', async () => {
  const from = { sessionId: 'maker', userId: 'me' }

  await expect(setThreadFullAccess('thread', from, true)).rejects.toThrow('Only a conversation in')
  expect(docs.size).toBe(0)
  await setFullAccess({ sessionId: 'maker', ownerUserId: 'me' }, person('me'), true)
  await setThreadFullAccess('thread', from, true)
  expect(await getSessionBypass('thread', 'me')).toBe(true)
})
