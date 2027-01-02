import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { boardPageHtml } from '@/lib/dashboards/board-conversion-page'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { dashboardPanels, nuphosDashboards } from '@/models'
import { boards } from '@/models/boards'

import { boardsRoutes } from './boards'

import type { BoardPageCard } from '@/lib/dashboards/board-conversion-page'
import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const EDITOR = new ObjectId()
const now = new Date()
const app = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', EDITOR.toHexString())
  await next()
})
app.use('/teams/:teamId/*', requireTeamMember())
app.route('/teams/:teamId/boards', boardsRoutes)
app.onError(errorHandler)

// The page every conversion wrote before the current one, kept to recognize it.
const fixture = join(import.meta.dir, '../lib/dashboards/board-conversion-page.v1.txt')
const retired = await Bun.file(fixture).text()
const retiredPage = (cards: BoardPageCard[]) =>
  retired.replace('__CARDS__', () => JSON.stringify(cards).replaceAll('<', String.raw`\u003c`))

const cards = ['Spend </script> $&', 'Orders "today"', 'Visits'].map((title) => ({
  id: new ObjectId().toHexString(),
  title,
}))
const [spend, orders, visits] = cards as [BoardPageCard, BoardPageCard, BoardPageCard]

/** A Board with this page, next to the Dashboard it was converted from. */
async function seed(html: string) {
  const _id = new ObjectId()
  const panels = cards.map(({ title }) => ({
    _id: new ObjectId(),
    teamId: TEAM,
    dashboardId: _id,
    title,
    kind: 'scalar' as const,
    scriptVersion: 1,
    versions: [{ version: 1, code: 'emit(1)', codeHash: 'h', authoredBy: 'agent', createdAt: now }],
    createdBy: EDITOR.toHexString(),
    createdAt: now,
    updatedAt: now,
  }))

  await nuphosDashboards().insertOne({
    _id,
    teamId: TEAM,
    name: 'Shop',
    layout: panels.map((panel, y) => ({ panelId: panel._id, x: 0, y, w: 6, h: 4 })),
    timeRange: { periodStart: now, periodEnd: now },
    createdBy: EDITOR.toHexString(),
    convertedAt: now,
    createdAt: now,
    updatedAt: now,
  })
  // Stored in another order than they are laid out in.
  await dashboardPanels().insertMany(panels.toReversed())
  await boards().insertOne({
    _id,
    teamId: TEAM.toHexString(),
    title: 'Shop',
    html,
    botId: null,
    items: [],
    createdAt: now,
    updatedAt: now,
  })

  return _id
}

async function request(id: ObjectId, body?: object) {
  const url = `/teams/${TEAM.toHexString()}/boards/${id.toHexString()}`
  const response = await app.request(url, {
    method: body ? 'PATCH' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  expect(response.status).toBe(200)

  return ((await response.json()) as { html: string }).html
}

const stored = async (id: ObjectId) => (await boards().findOne({ _id: id }))!.html

describe.skipIf(!process.env.TEST_MONGODB_URI)('the page of a converted Board', () => {
  beforeAll(async () => {
    await connectDb()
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
  })

  afterAll(async () => {
    await Promise.all(
      [nuphosDashboards(), dashboardPanels()].map((collection) =>
        collection.deleteMany({ teamId: TEAM }),
      ),
    )
    await boards().deleteMany({ teamId: TEAM.toHexString() })
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('an untouched one is sent as the current page, and the stored one stays', async () => {
    const old = retiredPage(cards)
    const id = await seed(old)

    expect(await request(id)).toBe(boardPageHtml(cards))
    expect(await request(id)).toBe(boardPageHtml(cards))
    expect(await request(id, { title: 'Shop floor' })).toBe(boardPageHtml(cards))
    expect(await stored(id)).toBe(old)
  })

  test('an edited one is sent as it is', async () => {
    const old = retiredPage(cards)
    const edited = {
      style: old.replace('margin:16px', 'margin:17px'),
      'added line': `${old}\n`,
      'renamed panel': retiredPage([{ ...spend, title: 'Cost' }, orders, visits]),
      'moved panel': retiredPage([orders, spend, visits]),
      'removed panel': retiredPage([spend, orders]),
      'no panels': retiredPage([]),
      'reformatted list': retired.replace('__CARDS__', () => JSON.stringify(cards, null, 1)),
      'broken list': retired.replace('__CARDS__', '['),
    }

    for (const [name, html] of Object.entries(edited)) {
      const id = await seed(html)

      expect(await request(id), name).toBe(html)
      expect(await stored(id), name).toBe(html)
    }
  })

  test('saving any page over an untouched one is kept', async () => {
    const id = await seed(retiredPage(cards))

    expect(await request(id, { html: '<h1>Ours</h1>' })).toBe('<h1>Ours</h1>')
    expect(await request(id)).toBe('<h1>Ours</h1>')
  })

  test('without its converted Dashboard to check against, it is sent as it is', async () => {
    const old = retiredPage(cards)
    const gone = await seed(old)

    await nuphosDashboards().deleteOne({ _id: gone })
    expect(await request(gone)).toBe(old)

    const active = await seed(old)

    await nuphosDashboards().updateOne({ _id: active }, { $unset: { convertedAt: '' } })
    expect(await request(active)).toBe(old)
  })
})
