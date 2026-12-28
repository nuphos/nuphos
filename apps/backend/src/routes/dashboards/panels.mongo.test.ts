import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { Collection, ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { dashboardPanels, nuphosDashboards } from '@/models'
import { createRouter } from '@/routes/registry/router'

import { registerDashboardPanelRoutes } from './panels'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const TEAM = new ObjectId()
const DASHBOARD = new ObjectId()
const PANEL = new ObjectId()
const CREATED = new Date('2026-12-01T00:00:00.000Z')
const filter = { _id: PANEL, teamId: TEAM }
const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', TEAM.toHexString() as VerifiedTeamId)
  c.set('userId', c.req.header('x-user') ?? 'ann')
  c.set('teamRole', 'EDITOR')
  await next()
})
registerDashboardPanelRoutes(createRouter('/teams/:teamId/dashboards', app), 'dashboards')

const save = (body: object, user = 'ann') =>
  app.request(
    `/teams/${TEAM.toHexString()}/dashboards/${DASHBOARD.toHexString()}/panels/${PANEL.toHexString()}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user': user },
      body: JSON.stringify(body),
    },
  )

async function stored() {
  const panel = await dashboardPanels().findOne(filter)

  if (!panel) throw new Error('panel is gone')

  return panel
}

/** Someone else's save, as another server would store it. */
const otherSave = () =>
  dashboardPanels().updateOne(filter, [
    { $set: { title: 'Theirs', updatedAt: { $add: ['$updatedAt', 1] } } },
  ])

const errorCode = async (res: Response) =>
  ((await res.json()) as { error?: { code?: string } }).error?.code

let spy: { mockRestore(): void } | undefined

/** Runs `step` after a save has read the panel and before it writes; the write is the real one. */
function beforeWrite(step: (write: number) => Promise<unknown>) {
  const original = Reflect.get(Collection.prototype, 'findOneAndUpdate') as (
    ...args: unknown[]
  ) => Promise<unknown>
  let writes = 0

  spy = spyOn(Collection.prototype, 'findOneAndUpdate').mockImplementation(async function (
    this: Collection,
    ...args: unknown[]
  ) {
    if (this.collectionName === dashboardPanels().collectionName) await step(++writes)

    return original.apply(this, args)
  } as never)

  return () => writes
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('saving a dashboard panel on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
  })

  beforeEach(async () => {
    await nuphosDashboards().insertOne({
      _id: DASHBOARD,
      teamId: TEAM,
      name: 'Acme costs',
      layout: [],
      timeRange: { periodStart: CREATED, periodEnd: CREATED },
      visibility: 'team',
      createdBy: 'ann',
      createdAt: CREATED,
      updatedAt: CREATED,
    })
    await dashboardPanels().insertOne({
      ...filter,
      dashboardId: DASHBOARD,
      title: 'Costs',
      kind: 'scalar',
      scriptVersion: 1,
      versions: [
        { version: 1, code: 'one', codeHash: 'one', authoredBy: 'ann', createdAt: CREATED },
      ],
      createdBy: 'ann',
      createdAt: CREATED,
      updatedAt: CREATED,
    })
  })

  afterEach(async () => {
    spy?.mockRestore()
    spy = undefined
    await dashboardPanels().deleteMany({ teamId: TEAM })
    await nuphosDashboards().deleteMany({ teamId: TEAM })
  })

  afterAll(closeDb)

  test('two saves of the code at once keep both versions', async () => {
    const bothRead = Promise.withResolvers<void>()

    beforeWrite((write) => {
      if (write === 2) bothRead.resolve()

      return bothRead.promise
    })
    const replies = await Promise.all([
      save({ code: 'from ann' }, 'ann'),
      save({ code: 'from ben' }, 'ben'),
    ])

    expect(replies.map((res) => res.status)).toEqual([200, 200])
    const panel = await stored()

    expect(panel.versions.map((v) => v.version)).toEqual([1, 2, 3])
    expect(panel.versions.map((v) => `${v.authoredBy}: ${v.code}`).sort()).toEqual([
      'ann: from ann',
      'ann: one',
      'ben: from ben',
    ])
    expect(panel.scriptVersion).toBe(3)
  })

  test('a save that lost to another one keeps what the other changed', async () => {
    beforeWrite((write) => (write === 1 ? otherSave() : Promise.resolve()))

    expect((await save({ code: 'two' })).status).toBe(200)
    expect(await stored()).toMatchObject({ title: 'Theirs', scriptVersion: 2 })
  })

  test('a save gives up after three lost tries and changes nothing', async () => {
    const writes = beforeWrite(otherSave)
    const res = await save({ code: 'two' })

    expect(res.status).toBe(409)
    expect(await errorCode(res)).toBe('panel_conflict')
    expect(writes()).toBe(3)
    expect(await stored()).toMatchObject({ title: 'Theirs', scriptVersion: 1 })
  })

  test('a save checks again that the member may edit the dashboard', async () => {
    beforeWrite(async () => {
      await otherSave()
      await nuphosDashboards().updateOne(
        { _id: DASHBOARD },
        { $set: { visibility: 'personal', createdBy: 'ben' } },
      )
    })
    const res = await save({ code: 'two' })

    expect(res.status).toBe(404)
    expect(await errorCode(res)).toBe('dashboard_not_found')
    expect((await stored()).scriptVersion).toBe(1)
  })

  test('a save of a panel deleted meanwhile finds no panel', async () => {
    beforeWrite(() => dashboardPanels().deleteOne(filter))
    const res = await save({ code: 'two' })

    expect(res.status).toBe(404)
    expect(await errorCode(res)).toBe('panel_not_found')
  })

  test('two saves in the same millisecond get different times', async () => {
    const ahead = new Date(Date.now() + 60_000)

    await dashboardPanels().updateOne(filter, { $set: { updatedAt: ahead } })
    expect((await save({ title: 'Later' })).status).toBe(200)
    expect((await stored()).updatedAt.getTime()).toBe(ahead.getTime() + 1)
  })
})
