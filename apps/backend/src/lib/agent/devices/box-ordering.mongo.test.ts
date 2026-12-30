// A Box row whose machine id was never recorded, against a real MongoDB and a local stand-in
// for instabox. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { CREATE_TIMEOUT_MS } from './box-instabox-client'
import { ORDERING_MS, startWithinLimit, teamBoxUsage } from './box-instabox-limit'
import { agentDevices } from './store'

const fresh = new ObjectId()
const abandoned = new ObjectId()

const halfMade = (team: ObjectId, ageMs: number) => ({
  userId: team.toHexString(),
  deviceId: `box-${team.toHexString()}`,
  label: 'Box',
  platform: 'linux',
  allowLocalExec: true,
  box: {
    provider: 'instabox' as const,
    teamId: team.toHexString(),
    createdBy: team.toHexString(),
    vcpus: 2,
  },
  createdAt: new Date(Date.now() - ageMs),
  updatedAt: new Date(),
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('a Box row without its machine', () => {
  const saved = { ...config.box }
  let instabox: ReturnType<typeof Bun.serve>

  beforeAll(async () => {
    await connectDb()
    instabox = Bun.serve({
      port: 0,
      fetch: () => Response.json({ machines: [], nextCursor: null }),
    })
    config.box.instabox = { apiKey: 'ibk_test', apiUrl: instabox.url.origin }
    config.box.defaultVcpuLimit = 2
    config.box.defaultMonthlyHours = undefined
    await teams().insertOne({ _id: abandoned, name: 'Abandoned', members: [] } as never)
    await agentDevices().insertMany([
      halfMade(fresh, CREATE_TIMEOUT_MS + 60_000),
      halfMade(abandoned, ORDERING_MS),
    ])
  })

  afterAll(async () => {
    Object.assign(config.box, saved)
    await instabox.stop(true)
    await agentDevices().deleteMany({
      'box.teamId': { $in: [fresh.toHexString(), abandoned.toHexString()] },
    })
    await teams().deleteOne({ _id: abandoned })
    await closeDb()
  })

  test('still counts just past the create timeout, as its order may still be waiting', async () => {
    expect((await teamBoxUsage(fresh.toHexString())).usedVcpus).toBe(2)
  })

  test('counts nothing and blocks no start once no order can be waiting', async () => {
    const teamId = abandoned.toHexString()

    expect((await teamBoxUsage(teamId)).usedVcpus).toBe(0)
    expect(await startWithinLimit(teamId, { vcpus: 2 }, () => Promise.resolve('started'))).toBe(
      'started',
    )
    // The row stays: a later delete still finds any machine by the row's device id.
    expect(await agentDevices().countDocuments({ 'box.teamId': teamId })).toBe(1)
  })
})
