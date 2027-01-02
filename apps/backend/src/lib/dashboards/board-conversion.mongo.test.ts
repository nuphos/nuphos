import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { canReadBoard } from '@/lib/boards/visibility'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import {
  dashboardPanels,
  dashboardPanelSnapshots,
  nuphosDashboards,
  teamHomeLayouts,
} from '@/models'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { convertDashboards, parseArguments } from '../../../scripts/convert-dashboards-to-boards'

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

const panel = (of: NuphosDashboard, code = 'emit(1)'): DashboardPanel => ({
  _id: new ObjectId(),
  teamId: TEAM,
  dashboardId: of._id,
  title: 'Total',
  kind: 'scalar',
  scriptVersion: 1,
  versions: [{ version: 1, code, codeHash: 'h', authoredBy: 'agent', createdAt: now }],
  createdBy: EDITOR.toHexString(),
  createdAt: now,
  updatedAt: now,
})

const shared = dashboard({ cadence: 'daily', nextRefreshAt: now })
const personal = dashboard({ visibility: 'personal' })
// Its creator is no longer a member of the team.
const orphaned = dashboard({ visibility: 'personal', createdBy: new ObjectId().toHexString() })
const empty = dashboard()
const sharedPanel = panel(shared)
// Added after `sharedPanel`, laid out before it.
const firstPanel = panel(shared, 'emit("first")')

shared.layout = [firstPanel, sharedPanel].map(({ _id }, y) => ({
  panelId: _id,
  x: 0,
  y,
  w: 6,
  h: 4,
}))
const personalPanel = panel(personal)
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
    await nuphosDashboards().insertMany([shared, personal, orphaned, empty])
    await dashboardPanels().insertMany([sharedPanel, firstPanel, personalPanel, panel(orphaned)])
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
    await teamHomeLayouts().insertMany([
      homeLayout(null, [
        pin(shared, sharedPanel._id),
        pin(personal, keptPanel),
        pin(shared, firstPanel._id),
      ]),
      homeLayout(EDITOR.toHexString(), [pin(shared, firstPanel._id), pin(shared, sharedPanel._id)]),
    ])
  })

  const keptPanel = new ObjectId()
  const pin = (of: NuphosDashboard, panelId: ObjectId) => ({
    dashboardId: of._id.toHexString(),
    panelId: panelId.toHexString(),
  })
  const cell = (of: NuphosDashboard, panelId: ObjectId) =>
    `panel:${of._id.toHexString()}/${panelId.toHexString()}`
  /** A home page with each pin on its own grid row. */
  const homeLayout = (userId: string | null, panels: ReturnType<typeof pin>[]) => ({
    _id: new ObjectId(),
    teamId: TEAM,
    userId,
    layout: {
      team: true,
      github: [],
      panels,
      grid: panels.map((at, y) => ({
        i: `panel:${at.dashboardId}/${at.panelId}`,
        x: 6,
        y,
        w: 6,
        h: 6,
      })),
    },
    updatedAt: now,
  })
  const home = async (userId: string | null = null) =>
    (await teamHomeLayouts().findOne({ teamId: TEAM, userId }))!.layout

  afterAll(async () => {
    await Promise.all(
      [nuphosDashboards(), dashboardPanels(), dashboardPanelSnapshots()].map((collection) =>
        collection.deleteMany({ teamId: TEAM }),
      ),
    )
    await boards().deleteMany({ teamId: TEAM.toHexString() })
    await teamHomeLayouts().deleteMany({ teamId: TEAM })
    await teams().deleteMany({ _id: TEAM })
    await closeDb()
  })

  const run = (apply: boolean) => convertDashboards({ apply, teamId: TEAM })
  const saved = () => boards().find({ teamId: TEAM.toHexString() }).toArray()

  test('a dry run writes nothing', async () => {
    expect(await run(false)).toMatchObject({
      converted: 3,
      private: 2,
      empty: 1,
      failed: 0,
    })
    expect(await saved()).toEqual([])
    expect((await nuphosDashboards().findOne({ _id: shared._id }))?.cadence).toBe('daily')
    expect((await home()).panels).toHaveLength(3)
    expect((await home(EDITOR.toHexString())).panels).toHaveLength(2)
  })

  test('converts a Dashboard once, with its last result, keeping a personal one private', async () => {
    expect(await run(true)).toMatchObject({ converted: 3, private: 2, failed: 0 })

    const all = await saved()

    expect(all).toHaveLength(3)
    const own = all.find((b) => b._id.equals(personal._id))!

    expect(own.createdBy).toBe(EDITOR.toHexString())
    expect(own.visibility).toBe('private')
    for (const role of ['ADMINISTRATOR', 'EDITOR'] as const) {
      expect(canReadBoard(own, { userId: new ObjectId().toHexString(), role }, true)).toBe(false)
    }
    // One whose creator left is the Administrators', as the Dashboard was.
    const left = all.find((b) => b._id.equals(orphaned._id))!
    const other = new ObjectId().toHexString()

    expect(canReadBoard(left, { userId: other, role: 'ADMINISTRATOR' }, false)).toBe(true)
    expect(canReadBoard(left, { userId: other, role: 'EDITOR' }, false)).toBe(false)
    const board = all.find((b) => b._id.equals(shared._id))!

    expect(board.visibility).toBeUndefined()
    expect(JSON.parse(board.items[1]!.dataJson)).toEqual({ output, ranAt: now.toISOString() })
    expect(board.runners![0]!.cadence).toBe('daily')

    const source = await nuphosDashboards().findOne({ _id: shared._id })

    expect(source?.convertedAt).toBeInstanceOf(Date)
    expect(source?.cadence).toBe('daily')
    expect(source?.nextRefreshAt).toBeUndefined()

    const boardId = shared._id.toHexString()
    const runnerFor = (script: string) =>
      board.runners!.find((runner) => runner.code.includes(script))!.id
    const first = runnerFor('emit("first")')
    const second = runnerFor('emit(1)')
    const moved = (itemId: string) => ({ boardId, itemId })
    const teamHome = await home()
    const editorHome = await home(EDITOR.toHexString())

    // A pin of a panel the Dashboard no longer has stays as it was.
    expect(teamHome.panels).toEqual([pin(personal, keptPanel)])
    expect(teamHome.runners).toEqual([moved(second), moved(first)])
    expect(teamHome.grid!.map((at) => at.i)).toEqual([
      `runner:${boardId}/${second}`,
      cell(personal, keptPanel),
      `runner:${boardId}/${first}`,
    ])
    expect(editorHome.panels).toEqual([])
    expect(editorHome.runners).toEqual([moved(first), moved(second)])
    expect(editorHome.grid).toEqual([
      { i: `runner:${boardId}/${first}`, x: 6, y: 0, w: 6, h: 6 },
      { i: `runner:${boardId}/${second}`, x: 6, y: 1, w: 6, h: 6 },
    ])

    // A Board deleted since is not brought back.
    await boards().deleteOne({ _id: shared._id })
    expect(await run(true)).toMatchObject({ converted: 0, private: 0, empty: 1 })
    expect(await saved()).toHaveLength(2)
    await boards().deleteOne({ _id: personal._id })
  })

  test('a failed Board write leaves the Dashboard as it was, and a rerun takes its latest', async () => {
    const retried = dashboard({ cadence: 'daily', nextRefreshAt: now })
    const source = panel(retried)

    await nuphosDashboards().insertOne(retried)
    await dashboardPanels().insertOne(source)
    // Something else already holds the id, so the insert fails.
    await boards().insertOne({
      _id: retried._id,
      teamId: TEAM.toHexString(),
      title: 'In the way',
      html: '',
      botId: null,
      items: [],
      createdAt: now,
      updatedAt: now,
    })
    const bystander = new ObjectId().toHexString()

    await teamHomeLayouts().insertOne(homeLayout(bystander, [pin(retried, source._id)]))
    const before = await home(bystander)

    expect(await run(true)).toMatchObject({ converted: 0, failed: 1 })
    expect(await home(bystander)).toEqual(before)
    const untouched = await nuphosDashboards().findOne({ _id: retried._id })

    expect(untouched?.convertedAt).toBeUndefined()
    expect(untouched?.nextRefreshAt).toEqual(now)

    await boards().deleteOne({ _id: retried._id })
    await dashboardPanels().updateOne(
      { _id: source._id },
      { $set: { 'versions.0.code': 'emit(2)' } },
    )

    expect(await run(true)).toMatchObject({ converted: 1, failed: 0 })
    expect((await saved())[0]!.runners![0]!.code).toContain('emit(2)')
  })

  test('reports a panel its author cannot run on a private Board', async () => {
    const mine = dashboard({ visibility: 'personal' })
    const author = new ObjectId()

    await teams().updateOne(
      { _id: TEAM },
      { $push: { members: { userId: author, role: 'EDITOR', joinedAt: now } } },
    )
    await nuphosDashboards().insertOne(mine)
    await dashboardPanels().insertOne({ ...panel(mine), createdBy: author.toHexString() })
    const log = spyOn(console, 'log')

    await run(false)
    expect(log.mock.calls.flat().join('\n')).toContain(
      `dashboard ${mine._id.toHexString()}: 1 panels, no schedule, 1 panels whose member`,
    )
    log.mockRestore()
  })

  test('arguments that could widen the run are refused', () => {
    const team = TEAM.toHexString()

    expect(parseArguments([])).toEqual({ apply: false })
    expect(parseArguments(['--apply', `--team=${team}`])).toEqual({ apply: true, teamId: TEAM })
    expect(parseArguments(['--apply', '--team', team])).toEqual({ apply: true, teamId: TEAM })
    for (const bad of [['--team'], ['--team='], ['--team', 'acme'], ['--tean', team], [team]])
      expect(() => parseArguments(['--apply', ...bad])).toThrow()
  })
})
