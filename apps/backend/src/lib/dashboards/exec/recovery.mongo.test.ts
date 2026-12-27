// What startup recovery reads and touches, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { dashboardPanelSnapshots } from '@/models'
import { setupCoreIndexes } from '@/models/indexes-core'

import { recoverDashboardPanelExecutions } from './recovery'

import type { DashboardPanelSnapshot } from '@/models'

const teamId = new ObjectId()
const FINISHED = 500

const row = (over: Partial<DashboardPanelSnapshot>): DashboardPanelSnapshot =>
  ({
    _id: new ObjectId(),
    teamId,
    dashboardId: new ObjectId(),
    panelId: new ObjectId(),
    codeHash: 'h',
    paramsHash: 'p',
    status: 'complete',
    expiresAt: new Date(Date.now() + 60_000),
    ...over,
  }) as DashboardPanelSnapshot

const orphan = row({ status: 'running' })
/** A run another replica is still working on. */
const leased = row({
  status: 'running',
  leaseId: 'other-replica',
  leaseUntil: new Date(Date.now() + 60_000),
})

const statusOf = async (_id: ObjectId) => (await dashboardPanelSnapshots().findOne({ _id }))?.status

describe.skipIf(!process.env.TEST_MONGODB_URI)('dashboard panel recovery', () => {
  beforeAll(async () => {
    await connectDb()
    await setupCoreIndexes()
    const finished = Array.from({ length: FINISHED }, () => row({}))

    await dashboardPanelSnapshots().insertMany([...finished, orphan, leased])
  })

  afterAll(async () => {
    await db().command({ profile: 0 })
    await dashboardPanelSnapshots().deleteMany({ teamId })
    await closeDb()
  })

  test('reads only running snapshots and leaves a leased run alone', async () => {
    const running = await dashboardPanelSnapshots().countDocuments({ status: 'running' })
    const since = new Date()

    await db().command({ profile: 2 })
    await recoverDashboardPanelExecutions()
    await db().command({ profile: 0 })

    const scan = await db()
      .collection('system.profile')
      .findOne({
        ts: { $gte: since },
        ns: `${db().databaseName}.${dashboardPanelSnapshots().collectionName}`,
        op: 'query',
        'command.projection': { _id: 1 },
        'command.filter': { status: 'running' },
      })

    expect(scan?.docsExamined).toBe(running)

    for (let i = 0; i < 100 && (await statusOf(orphan._id)) === 'running'; i++) await Bun.sleep(20)
    expect(await statusOf(orphan._id)).toBe('failed')
    expect(await statusOf(leased._id)).toBe('running')
  })
})
