// A free Box whose pause was never recorded, against a real MongoDB and a local stand-in
// for instabox. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { closeDb, connectDb, db } from '@/lib/db'
import { useRedis } from '@/lib/test/doubles/redis'

import { sweepFreeBoxes } from './box-free-sweep'
import { sampleId } from './box-usage-history'

// Each sweep here is its own minute.
useRedis({ claimRun: () => Promise.resolve(true) })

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

const newest = async (teamId: string) =>
  (await samples().find({ teamId }).sort({ at: -1 }).limit(1).next())?.usedVcpus

/** Waits for a reading, which the sweep does not await. */
const until = async (done: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 200 && !(await done()); i++) await Bun.sleep(10)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('free Box sweep, stale usage', () => {
  const saved = { ...config.box }
  const reads: string[] = []
  let answer = 401
  let answered = 0
  let instabox: ReturnType<typeof Bun.serve>

  beforeAll(async () => {
    await connectDb()
    // instabox with no machines at all: every Box of these teams is paused or gone.
    instabox = Bun.serve({
      port: 0,
      fetch: (request) => {
        const team = new URL(request.url).searchParams.get('metadata')

        if (team) reads.push(team.replace('teamId:', ''))
        answered += 1

        return answer === 200
          ? Response.json({ machines: [], nextCursor: null })
          : Response.json({ error: { code: 'unauthorized', message: 'no' } }, { status: answer })
      },
    })
    config.box.instabox = { apiKey: 'ibk_test', apiUrl: instabox.url.origin }
    config.box.defaultVcpuLimit = 2
    config.box.defaultMonthlyHours = 50
    await samples().insertMany([
      // Paused, but the last reading still says running.
      sample(stale, 10, 2),
      sample(paused, 10, 2),
      sample(paused, 9, 0),
    ])
  })

  afterAll(async () => {
    Object.assign(config.box, saved)
    await instabox.stop(true)
    await samples().deleteMany({ teamId: { $in: [stale, paused] } })
    await closeDb()
  })

  test('reads a team whose last reading says running until it records nothing running', async () => {
    // instabox refuses every call: the sweep fails on listing, and nothing is recorded.
    await sweepFreeBoxes().catch(() => {})
    expect(await newest(stale)).toBe(2)

    answer = 200
    await sweepFreeBoxes()
    await until(async () => (await newest(stale)) === 0)
    expect(await newest(stale)).toBe(0)
    expect(reads).toContain(stale)
    expect(reads).not.toContain(paused)

    // Recorded, so the next sweep leaves the team alone.
    reads.length = 0
    const before = answered

    await sweepFreeBoxes()
    await until(() => answered > before)
    await Bun.sleep(100)
    expect(reads).not.toContain(stale)
  })

  test('keeps the team listed when its own reading fails', async () => {
    const failing = new ObjectId().toHexString()
    let fail = true

    await samples().insertOne(sample(failing, 10, 2))
    await instabox.stop(true)
    // The list of running machines answers; the read of this team's machines fails once.
    instabox = Bun.serve({
      port: 0,
      fetch: (request) => {
        const mine = new URL(request.url).searchParams.get('metadata') === `teamId:${failing}`

        if (mine) reads.push(failing)
        if (!mine || !fail) return Response.json({ machines: [], nextCursor: null })
        fail = false

        return Response.json({ error: { code: 'unauthorized', message: 'no' } }, { status: 401 })
      },
    })
    config.box.instabox = { apiKey: 'ibk_test', apiUrl: instabox.url.origin }
    reads.length = 0

    await sweepFreeBoxes()
    await until(() => !fail)
    await Bun.sleep(100)
    expect(await newest(failing)).toBe(2)

    await sweepFreeBoxes()
    await until(async () => (await newest(failing)) === 0)
    expect(await newest(failing)).toBe(0)
    await samples().deleteMany({ teamId: failing })
  })
})
