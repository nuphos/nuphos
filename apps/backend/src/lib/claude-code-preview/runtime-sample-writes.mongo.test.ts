// Usage is read, and host metrics arrive, far more often than either changes, so both
// must reach the database once per new sample. Runs when TEST_MONGODB_URI is set, with
// MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'


import {
  recordDeviceMetricSample,
  runtimeMetricSamples,
  setupRuntimeMetricIndexes,
} from './runtime-metrics-store'
import { fetchRuntimeQuota } from './runtime-quota'
import { setupRuntimeQuotaHistoryIndexes } from './runtime-quota-history'

import type { RuntimeInstance } from './runtime-instances'

import { closeDb, connectDb, db } from '@/lib/db'

const RUN = new ObjectId().toHexString()
const RUNTIME = `${RUN}-runtime`
const quotaSamples = () => db().collection('agent_runtime_quota_samples')

const onComputer = (usageAt: string): RuntimeInstance => ({
  id: RUNTIME,
  provider: 'claude-code',
  label: 'Claude Code',
  status: 'active',
  kind: 'local',
  createdAt: usageAt,
  local: {
    ownerUserId: RUN,
    deviceId: RUN,
    deviceLabel: 'computer',
    online: true,
    signedIn: true,
    usage: { five_hour: { utilization: 10, resets_at: null } },
    usageAt,
  },
})

/** Update commands the database received for one collection while `run` ran, writing or not. */
async function updatesSent(collection: string, run: () => void | Promise<void>): Promise<number> {
  const since = new Date()
  const ns = `${db().databaseName}.${collection}`

  await db().command({ profile: 2 })
  try {
    await run()
    // The writes are fire-and-forget.
    await Bun.sleep(500)
  } finally {
    await db().command({ profile: 0 })
  }

  return db()
    .collection('system.profile')
    .countDocuments({ ns, op: 'update', ts: { $gte: since }, 'command.q._id': { $regex: RUN } })
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('runtime sample writes', () => {
  beforeAll(async () => {
    await connectDb()
    // Creates both collections, so no write below races to create one.
    await setupRuntimeQuotaHistoryIndexes()
    await setupRuntimeMetricIndexes()
  })
  afterAll(async () => {
    await quotaSamples().deleteMany({ runtimeId: RUNTIME })
    await runtimeMetricSamples().deleteMany({ runtimeId: { $regex: RUN } })
    await closeDb()
  })

  test('repeated usage reads write each reading once', async () => {
    const first = onComputer(new Date(Date.now() - 60_000).toISOString())
    const next = onComputer(new Date().toISOString())

    const sent = await updatesSent('agent_runtime_quota_samples', async () => {
      for (let i = 0; i < 20; i++) await fetchRuntimeQuota(first)
      for (let i = 0; i < 20; i++) await fetchRuntimeQuota(next)
    })

    expect(sent).toBe(2)
    expect(await quotaSamples().countDocuments({ runtimeId: RUNTIME })).toBe(2)
  })

  test('host metrics reports write once per 30s bucket', async () => {
    const start = Math.floor(Date.now() / 30_000) * 30_000
    const metrics = {
      cpuPercent: 5,
      memory: { used: 1, total: 2 },
      disk: { used: 1, total: 2 },
    } as Parameters<typeof recordDeviceMetricSample>[2]

    const sent = await updatesSent('agent_runtime_metric_samples', () => {
      // A report every 5 seconds for one minute.
      for (let i = 0; i < 12; i++) recordDeviceMetricSample(RUN, RUN, metrics, start + i * 5_000)
    })

    expect(sent).toBe(2)
    expect(await runtimeMetricSamples().countDocuments({ runtimeId: { $regex: RUN } })).toBe(2)
  })
})
