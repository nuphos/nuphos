// Where a team's plan is billed, as the billing service records it on the team document.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { teamVcpuLimit } from './box-instabox-limit'

const NONE = new ObjectId()
const OLD_STRIPE = new ObjectId()
const STRIPE = new ObjectId()
const APPLE = new ObjectId()

describe.skipIf(!process.env.TEST_MONGODB_URI)('plan source', () => {
  beforeAll(async () => {
    await connectDb()
    await teams().insertMany([
      { _id: NONE, name: 'No plan', members: [] },
      // Plans from before billing recorded a source.
      { _id: OLD_STRIPE, name: 'Old plan', members: [], boxVcpuLimit: 4 },
      { _id: STRIPE, name: 'Web plan', members: [], boxVcpuLimit: 12, planSource: 'stripe' },
      { _id: APPLE, name: 'App Store plan', members: [], boxVcpuLimit: 24, planSource: 'apple' },
    ] as never)
  })

  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [NONE, OLD_STRIPE, STRIPE, APPLE] } })
    await closeDb()
  })

  test('a team without its own plan has no source', async () => {
    expect(await teamVcpuLimit(NONE.toHexString())).toMatchObject({ own: false, source: null })
  })

  test('a plan without a recorded source is billed on the web', async () => {
    expect(await teamVcpuLimit(OLD_STRIPE.toHexString())).toEqual({
      limit: 4,
      own: true,
      source: 'stripe',
    })
  })

  test('a recorded source is reported as is', async () => {
    expect(await teamVcpuLimit(STRIPE.toHexString())).toEqual({
      limit: 12,
      own: true,
      source: 'stripe',
    })
    expect(await teamVcpuLimit(APPLE.toHexString())).toEqual({
      limit: 24,
      own: true,
      source: 'apple',
    })
  })
})
