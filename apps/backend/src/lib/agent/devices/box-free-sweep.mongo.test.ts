// A free Box whose pause was never recorded, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { closeDb, connectDb, db } from '@/lib/db'

import { teamVcpuHours } from './box-free'
import { sweepFreeBoxes } from './box-free-sweep'
import { sampleId, teamsLastReadRunning } from './box-usage-history'

const stale = new ObjectId().toHexString()
const paused = new ObjectId().toHexString()
const now = Date.now()
const DAY_MS = 86_400_000

const samples = () =>
  db().collection<{ _id: string; teamId: string; at: Date; usedVcpus: number }>('box_usage_samples')

const sample = (teamId: string, daysAgo: number, usedVcpus: number) => {
  const at = new Date(now - daysAgo * DAY_MS)

  return { _id: sampleId(teamId, at), teamId, at, usedVcpus }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('free Box sweep, stale usage', () => {
  const saved = { ...config.box }

  beforeAll(async () => {
    await connectDb()
    config.box.instabox = { apiKey: 'ibk_test' }
    config.box.defaultVcpuLimit = 2
    config.box.defaultMonthlyHours = 50
    await samples().insertMany([
      // Paused, but the last reading still says running.
      sample(stale, 20, 0),
      sample(stale, 10, 2),
      sample(paused, 10, 2),
      sample(paused, 9, 0),
    ])
  })

  afterAll(async () => {
    Object.assign(config.box, saved)
    await samples().deleteMany({ teamId: { $in: [stale, paused] } })
    await closeDb()
  })

  test('reads again a team whose last reading says running while no Box of it is', async () => {
    const noted: string[] = []

    await sweepFreeBoxes(now, {
      running: () => Promise.resolve([]),
      lastReadRunning: teamsLastReadRunning,
      subscribed: () => Promise.resolve(new Set()),
      monthVcpuHours: () => Promise.resolve(0),
      presence: () => Promise.resolve(null),
      busy: () => Promise.resolve(false),
      pause: () => Promise.resolve(),
      noteUsage: (teamId) => noted.push(teamId),
    })

    expect(noted.filter((id) => id === stale || id === paused)).toEqual([stale])
    // What that reading records: nothing running, so the series stops counting from here.
    await samples().insertOne(sample(stale, 0, 0))
    expect(await teamVcpuHours(stale, now, now + 7 * DAY_MS)).toBe(0)
  })
})
