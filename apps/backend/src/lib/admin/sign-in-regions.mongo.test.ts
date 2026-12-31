// Daily counts by sign-in country, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentMessages } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { userSessions } from '@/lib/identity/sessions'
import { users } from '@/lib/identity/shared'

import { listSignInRegions, recordSignInRegions, signInRegionDays } from './sign-in-regions'

// A day no other suite writes to.
const NOON = new Date('2031-03-04T12:00:00Z')
// The first moment that day may be counted.
const NEXT = new Date('2031-03-05T03:00:00Z')
const EARLIER = new Date('2031-01-01T00:00:00Z')
const HOUR_MS = 3_600_000

describe.skipIf(!process.env.TEST_MONGODB_URI)('sign-in region counts', () => {
  const userIds: ObjectId[] = []
  const sessionId = `regions-${new ObjectId().toHexString()}`
  let index = 0

  const idAt = (date: Date) => {
    const id = new ObjectId(
      Math.floor(date.getTime() / 1000)
        .toString(16)
        .padStart(8, '0') + new ObjectId().toHexString().slice(8),
    )

    return id
  }

  const signIn = (id: ObjectId, country?: string, lastUsedAt = NOON) =>
    userSessions().insertOne({
      _id: new ObjectId(),
      secretHash: new ObjectId().toHexString(),
      userId: id.toHexString(),
      createdAt: lastUsedAt,
      lastUsedAt,
      expiresAt: new Date('2031-04-04T00:00:00Z'),
      ip: '203.0.113.7',
      ...(country ? { country } : {}),
    })

  const addUser = async (createdAt: Date, country?: string, fields: object = {}, at = NOON) => {
    const _id = idAt(createdAt)

    userIds.push(_id)
    await users().insertOne({
      _id,
      email: `${_id.toHexString()}@example.com`,
      createdAt,
      ...fields,
    } as never)
    await signIn(_id, country, at)

    return _id
  }

  const say = (id: string, metadata: object = {}, sentAt = NOON, insertedAt = sentAt) =>
    agentMessages().insertOne({
      _id: idAt(insertedAt),
      sessionId,
      userId: id,
      index: index++,
      messageId: `m${String(index)}`,
      role: 'user',
      parts: [],
      createdAt: insertedAt,
      metadata: {
        version: 1,
        source: 'nuphos',
        sentAt: sentAt.toISOString(),
        sender: { type: 'user', id, displayName: 'Someone' },
        ...metadata,
      },
    } as never)

  const times = async (count: number, run: () => Promise<unknown>) => {
    for (let at = 0; at < count; at++) await run()
  }
  const addActive = async (country?: string, fields?: object) => {
    const id = await addUser(EARLIER, country, fields)

    await say(id.toHexString())

    return id
  }
  const rows = () => listSignInRegions(1, NEXT)

  const clear = async () => {
    await Promise.all([
      users().deleteMany({ _id: { $in: userIds } }),
      userSessions().deleteMany({ userId: { $in: userIds.map((id) => id.toHexString()) } }),
      agentMessages().deleteMany({ sessionId }),
      signInRegionDays().deleteMany({ _id: { $gte: '2031-02-01', $lt: '2031-04-01' } }),
    ])
    userIds.length = 0
  }

  beforeAll(connectDb)
  beforeEach(clear)
  afterAll(async () => {
    await clear()
    await closeDb()
  })

  test('counts new and active users exactly, however few, with no country as unknown', async () => {
    await times(5, () => addUser(NOON, 'JP'))
    await times(6, () => addActive('US'))
    await addUser(NOON, 'US')
    await addActive('FR')
    await addActive()
    await recordSignInRegions(NEXT)

    expect(await rows()).toEqual([
      { date: '2031-03-04', country: 'FR', newUsers: 0, activeUsers: 1 },
      { date: '2031-03-04', country: 'JP', newUsers: 5, activeUsers: 0 },
      { date: '2031-03-04', country: 'US', newUsers: 1, activeUsers: 6 },
      { date: '2031-03-04', country: 'unknown', newUsers: 0, activeUsers: 1 },
    ])
  })

  test('leaves out accounts with usage data off, and deleted ones, before storing', async () => {
    const off = { usageDataOffDevices: ['phone'] }

    await times(5, () => addActive('US'))
    await addActive('US', off)
    await addActive(undefined, off)
    await addUser(NOON, 'US', off)
    await addActive('US', { deletedAt: NOON })
    // Turned off and on again: counted.
    await addActive('US', { usageDataOffDevices: [] })
    await recordSignInRegions(NEXT)

    expect(await signInRegionDays().findOne({ _id: '2031-03-04' })).toEqual({
      _id: '2031-03-04',
      regions: [
        { country: 'US', newUsers: 0, activeUsers: 6 },
        { country: 'unknown', newUsers: 0, activeUsers: 0 },
      ],
      createdAt: NEXT,
    })
  })

  test('a finished day keeps its counts after sign-out and later opt-out', async () => {
    await times(5, () => addActive('US'))
    await recordSignInRegions(NEXT)
    const before = await rows()

    await userSessions().deleteMany({ userId: { $in: userIds.map((id) => id.toHexString()) } })
    await users().updateMany({ _id: { $in: userIds } }, { $set: { usageDataOffDevices: ['a'] } })
    await recordSignInRegions(new Date(NEXT.getTime() + HOUR_MS))

    expect(await rows()).toEqual(before)
    expect(before[0]).toMatchObject({ country: 'US', activeUsers: 5 })
  })

  test('fills in missed days of the last 14, and never changes a stored one', async () => {
    const daysBack = (days: number) => new Date(NOON.getTime() - days * 24 * HOUR_MS)
    const kept = { _id: '2031-03-02', regions: [], createdAt: EARLIER }
    const all = () => listSignInRegions(20, NEXT)

    await signInRegionDays().insertOne(kept)
    // Yesterday, a stored day, the oldest day in reach and the one before it.
    for (const days of [0, 2, 13, 14])
      await times(5, () => addUser(daysBack(days), 'US', {}, daysBack(days)))
    // Signed out before the day was counted.
    const left = await addUser(daysBack(13), 'US')

    await userSessions().deleteMany({ userId: left.toHexString() })
    await recordSignInRegions(NEXT)
    const first = await all()

    expect(first.filter((row) => row.newUsers)).toEqual([
      { date: '2031-02-19', country: 'US', newUsers: 5, activeUsers: 0 },
      { date: '2031-02-19', country: 'unknown', newUsers: 1, activeUsers: 0 },
      { date: '2031-03-04', country: 'US', newUsers: 5, activeUsers: 0 },
    ])
    expect(
      await signInRegionDays().countDocuments({ _id: { $gte: '2031-02-01', $lt: '2031-04-01' } }),
    ).toBe(14)
    expect(await signInRegionDays().findOne({ _id: kept._id })).toEqual(kept)

    await times(5, () => addUser(daysBack(13), 'JP', {}, daysBack(13)))
    await recordSignInRegions(new Date(NEXT.getTime() + HOUR_MS))
    expect(await all()).toEqual(first)
  })

  test('takes the country last used, ignoring website sign-ins and ones after the day', async () => {
    await times(5, async () => {
      const id = await addActive('US')

      await signIn(id, 'DE', EARLIER)
      await signIn(id, undefined, new Date(NOON.getTime() + HOUR_MS))
      await signIn(id, 'BR', new Date(NEXT.getTime() - 60_000))
    })
    await recordSignInRegions(NEXT)

    expect((await rows()).map((row) => row.country)).toEqual(['US', 'unknown'])
  })

  test('only a message a person sent in Nuphos that day makes them active, once', async () => {
    const id = (await addUser(EARLIER)).toHexString()
    const active = async () => {
      await signInRegionDays().deleteMany({ _id: '2031-03-04' })
      await recordSignInRegions(NEXT)

      return (await rows()).find((row) => row.country === 'unknown')?.activeUsers
    }

    await say(id, { sender: { type: 'agent', id, onBehalfOf: { id, displayName: '' } } })
    await say(id, { sender: { type: 'system', id: 'trigger' } })
    await say(id, { source: 'slack' })
    // A transcript rewritten that day, and a message from after midnight.
    await say(id, {}, EARLIER, NOON)
    await say(id, {}, new Date('2031-03-05T00:00:00Z'))
    // A script with a CLI token, and an MCP client.
    await say(id, { cliTokenId: 'token' })
    await say(id, { via: 'mcp' })
    // Imported from another server: its sender is only a claim.
    await agentMessages().insertOne({
      _id: idAt(NOON),
      sessionId,
      userId: id,
      index: index++,
      messageId: 'imported',
      role: 'user',
      parts: [],
      createdAt: NOON,
      importedMetadata: {
        source: 'nuphos',
        sentAt: NOON.toISOString(),
        sender: { type: 'user', id, displayName: 'Someone' },
      },
    } as never)
    expect(await active()).toBe(0)

    await say(id)
    await say(id)
    expect(await active()).toBe(1)
  })

  test('waits three hours, so a message stored after midnight still counts', async () => {
    const id = await addUser(EARLIER, 'US')
    const midnight = new Date('2031-03-05T00:00:00Z').getTime()

    // Sent just before midnight, stored when the turn before it had ended.
    await say(id.toHexString(), {}, new Date(midnight - 1), new Date(midnight + 3 * HOUR_MS - 1000))
    await recordSignInRegions(new Date(NEXT.getTime() - 1))
    expect(await signInRegionDays().findOne({ _id: '2031-03-04' })).toBeNull()

    await recordSignInRegions(NEXT)
    expect((await rows())[0]).toMatchObject({ country: 'US', activeUsers: 1 })
  })

  test('a day that fails holds up no other, and is counted by the next sweep', async () => {
    const dates = async () =>
      (
        await signInRegionDays()
          .find({ _id: { $gte: '2031-02-01', $lt: '2031-04-01' } })
          .toArray()
      )
        .map((day) => day._id)
        .sort((a, b) => a.localeCompare(b))

    await recordSignInRegions(NEXT, (start) =>
      start.toISOString().startsWith('2031-03-04')
        ? Promise.reject(new Error('operation exceeded time limit'))
        : Promise.resolve([]),
    )
    expect(await dates()).toHaveLength(13)
    expect(await dates()).not.toContain('2031-03-04')

    await recordSignInRegions(new Date(NEXT.getTime() + HOUR_MS))
    expect(await dates()).toHaveLength(14)
    expect(await dates()).toContain('2031-03-04')
  })

  test('returns and stores no identifiers', async () => {
    await times(5, () => addActive('US'))
    await recordSignInRegions(NEXT)
    const returned = await rows()
    const text = JSON.stringify([returned, await signInRegionDays().findOne({ _id: '2031-03-04' })])

    for (const id of userIds) expect(text).not.toContain(id.toHexString())
    expect(text).not.toMatch(/@|203\.0\.113/)
    for (const row of returned) {
      expect(Object.keys(row)).toEqual(['date', 'country', 'newUsers', 'activeUsers'])
    }
  })
})
