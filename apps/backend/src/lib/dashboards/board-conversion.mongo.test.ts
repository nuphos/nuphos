import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { dashboardPanels, dashboardPanelSnapshots, nuphosDashboards } from '@/models'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { convertDashboards } from '../../../scripts/convert-dashboards-to-boards'

import { headCode, resolveParams } from './exec/params'

import type { DashboardPanel, NuphosDashboard } from '@/models'

const TEAM = new ObjectId()
const EDITOR = new ObjectId()
const now = new Date()

const dashboard = (over: Partial<NuphosDashboard> = {}): NuphosDashboard => ({
  _id: new ObjectId(),
  teamId: TEAM,
  name: 'Spend',
  layout: [],
  timeRange: { periodStart: new Date('2026-03-01'), periodEnd: new Date('2026-03-31') },
  createdBy: EDITOR.toHexString(),
  createdAt: now,
  updatedAt: now,
  ...over,
})

const panel = (of: NuphosDashboard): DashboardPanel => ({
  _id: new ObjectId(),
  teamId: TEAM,
  dashboardId: of._id,
  title: 'Total',
  kind: 'scalar',
  scriptVersion: 1,
  versions: [{ version: 1, code: 'emit(1)', codeHash: 'h', authoredBy: 'agent', createdAt: now }],
  createdBy: EDITOR.toHexString(),
  createdAt: now,
  updatedAt: now,
})

const shared = dashboard({ cadence: 'daily', nextRefreshAt: now })
const personal = dashboard({ visibility: 'personal' })
const empty = dashboard()
const sharedPanel = panel(shared)
const output = { kind: 'scalar' as const, title: 'Total', value: 7, unit: 'usd' as const }

describe.skipIf(!process.env.TEST_MONGODB_URI)('Dashboard to Board conversion on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    await ensureBoardIndexes()
    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      avatarUrl: '',
      ownerID: EDITOR,
      contactEmails: [],
      members: [{ userId: EDITOR, role: 'EDITOR', joinedAt: now }],
      createdAt: now,
      updatedAt: now,
    })
    await nuphosDashboards().insertMany([shared, personal, empty])
    await dashboardPanels().insertMany([sharedPanel, panel(personal)])
    await dashboardPanelSnapshots().insertOne({
      _id: new ObjectId(),
      teamId: TEAM,
      dashboardId: shared._id,
      panelId: sharedPanel._id,
      scriptVersion: 1,
      codeHash: headCode(sharedPanel).codeHash,
      ...resolveParams(shared, sharedPanel),
      requestedAt: now,
      finishedAt: now,
      status: 'complete',
      output,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    })
  })

  afterAll(async () => {
    await Promise.all(
      [nuphosDashboards(), dashboardPanels(), dashboardPanelSnapshots()].map((collection) =>
        collection.deleteMany({ teamId: TEAM }),
      ),
    )
    await boards().deleteMany({ teamId: TEAM.toHexString() })
    await teams().deleteMany({ _id: TEAM })
    await closeDb()
  })

  const run = (apply: boolean) => convertDashboards({ apply, teamId: TEAM })
  const saved = () => boards().find({ teamId: TEAM.toHexString() }).toArray()

  test('a dry run writes nothing', async () => {
    expect(await run(false)).toMatchObject({ converted: 1, private: 1, empty: 1, failed: 0 })
    expect(await saved()).toEqual([])
    expect((await nuphosDashboards().findOne({ _id: shared._id }))?.cadence).toBe('daily')
  })

  test('converts a team Dashboard once, with its last result, and leaves the private one', async () => {
    expect(await run(true)).toMatchObject({ converted: 1, private: 1, empty: 1, failed: 0 })

    const [board, ...others] = await saved()

    expect(others).toEqual([])
    expect(board!._id).toEqual(shared._id)
    expect(JSON.parse(board!.items[0]!.dataJson)).toEqual({ output, ranAt: now.toISOString() })
    expect(board!.runners![0]!.cadence).toBe('daily')

    const source = await nuphosDashboards().findOne({ _id: shared._id })

    expect(source?.convertedAt).toBeInstanceOf(Date)
    expect(source?.cadence).toBeUndefined()
    expect(source?.nextRefreshAt).toBeUndefined()

    // A Board deleted since is not brought back.
    await boards().deleteOne({ _id: shared._id })
    expect(await run(true)).toMatchObject({ converted: 0, private: 1, empty: 1 })
    expect(await saved()).toEqual([])
  })
})
