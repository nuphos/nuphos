// A free Box refused to a team whose owner's email the deployment lists, against a real database.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { closeDb, connectDb } from '@/lib/db'
import { teams, users } from '@/lib/identity/shared'

import { assertFreeAllowance } from './box-free'

const [OWNER, OTHER] = [new ObjectId(), new ObjectId()]
const [LISTED_TEAM, OTHER_TEAM] = [new ObjectId(), new ObjectId()]
const now = Date.UTC(2026, 11, 18)
const used = () => Promise.resolve(0)
const free = (team: ObjectId) => assertFreeAllowance(team.toHexString(), 0, true, now, used)

describe.skipIf(!process.env.TEST_MONGODB_URI)('free Box blocked owners', () => {
  beforeAll(async () => {
    await connectDb()
    config.box.defaultMonthlyHours = 50
    config.box.defaultVcpuLimit = 2
    const createdAt = new Date('2026-11-01T00:00:00Z')

    await users().insertMany([
      { _id: OWNER, email: 'Listed.Owner@Example.com', name: '', createdAt },
      { _id: OTHER, email: 'other@example.com', name: '', createdAt },
    ] as never)
    await teams().insertMany([
      { _id: LISTED_TEAM, ownerID: OWNER },
      { _id: OTHER_TEAM, ownerID: OTHER },
    ] as never)
  })

  afterAll(async () => {
    await users().deleteMany({ _id: { $in: [OWNER, OTHER] } })
    await teams().deleteMany({ _id: { $in: [LISTED_TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('a listed owner is refused whatever the email’s case, an unlisted one and an empty list are not', async () => {
    config.box.freeBlockedEmails = ['listed.owner@example.com']
    await expect(free(LISTED_TEAM)).rejects.toMatchObject({ status: 402, code: 'box_vcpu_limit' })
    await free(OTHER_TEAM)
    config.box.freeBlockedEmails = []
    await free(LISTED_TEAM)
  })
})
