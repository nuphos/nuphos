// An end-to-end encrypted team's turns run memory-off (nuphos/nuphos#7147). Runs when
// TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { resolveTurnProvider } from './runtime'

const TEAM = new ObjectId()
const MEMORY_OFF_TEAM = new ObjectId()

describe.skipIf(!process.env.TEST_MONGODB_URI)('memory in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      ownerID: new ObjectId(),
      members: [],
      createdAt: now,
      updatedAt: now,
      encryption: { state: 'enabling', since: now },
    } as never)
    await teams().insertOne({
      _id: MEMORY_OFF_TEAM,
      name: 'Acme memory-off team',
      ownerID: new ObjectId(),
      members: [],
      createdAt: now,
      updatedAt: now,
      memoryOff: true,
    } as never)
  })
  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [TEAM, MEMORY_OFF_TEAM] } })
    await closeDb()
  })

  test('a turn resolves memory-off, so it neither recalls nor saves', async () => {
    expect(
      await resolveTurnProvider({ memoryProvider: 'native' }, { teamId: TEAM.toHexString() }),
    ).toEqual({ kind: 'disabled', providerId: 'native', reason: 'encrypted' })
  })

  test('a team whose administrator turned memory off resolves memory-off too', async () => {
    expect(
      await resolveTurnProvider(
        { memoryProvider: 'native' },
        { teamId: MEMORY_OFF_TEAM.toHexString() },
      ),
    ).toEqual({ kind: 'disabled', providerId: 'native', reason: 'team_off' })
  })
})
