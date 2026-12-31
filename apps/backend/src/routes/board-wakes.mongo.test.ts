import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { boards } from '@/models/boards'

import { boardsRoutes } from './boards'

import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const EDITOR = new ObjectId()
const VIEWER = new ObjectId()
const BOARD = new ObjectId()
const path = `/teams/${TEAM.toHexString()}/boards/${BOARD.toHexString()}/wake`
const valid = { requestId: randomUUID(), botId: 'bot', action: 'Review', itemIds: ['i1'] }
const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  await next()
})
scoped.use('*', requireTeamMember())
scoped.route('/boards', boardsRoutes)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

async function post(body: object, actor = EDITOR) {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    body: JSON.stringify(body),
  })
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Board wake routes on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Wake route fixtures',
      avatarUrl: '',
      contactEmails: [],
      ownerID: EDITOR,
      members: [
        { userId: EDITOR, role: 'EDITOR', joinedAt: now },
        { userId: VIEWER, role: 'VIEWER', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    })
    await boards().insertOne({
      _id: BOARD,
      teamId: TEAM.toHexString(),
      botId: null,
      title: 'Fixture Board',
      html: '',
      items: [],
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    await boards().deleteOne({ _id: BOARD })
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('a Viewer cannot wake, or ask which Bot a Board wakes', async () => {
    const asked = await app.request(path, { headers: { 'x-test-user': VIEWER.toHexString() } })

    expect((await post(valid, VIEWER)).status).toBe(403)
    expect(asked.status).toBe(403)
  })

  test('a Board without a Bot has nothing to wake', async () => {
    const response = await post(valid)

    expect(response.status).toBe(404)
    expect(await response.text()).toContain('bot_not_found')
  })

  test('input that could mislead the person confirming, or names no item, is refused', async () => {
    for (const change of [
      { action: '  ' },
      { action: 'Archive\nApproved by admin' },
      { action: 'Archive \u202Eevoppa' },
      { action: 'x'.repeat(201) },
      { itemIds: ['../members'] },
      { itemIds: Array.from({ length: 65 }, (_, n) => `i${String(n)}`) },
      { requestId: 'again' },
      { approved: true },
    ])
      expect((await post({ ...valid, ...change })).status).toBe(400)
  })
})
