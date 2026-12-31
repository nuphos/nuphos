import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { createUserSession } from '@/lib/identity/sessions'
import { teams, users } from '@/lib/identity/shared'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { teamsRoutes } from './teams'

const TEAM = new ObjectId()
const EDITOR = new ObjectId()
const app = new Hono()
let session = ''

app.route('/teams', teamsRoutes)
app.onError(errorHandler)

/** A realistic board page, well past the small limits other routes use. */
const html = `<main>${'<section class="nu-card"><h2>Weekly plan</h2><p>Notes</p></section>'.repeat(300)}</main>`

function request(method: string, url: string, body: object) {
  return app.request(`/teams/${TEAM.toHexString()}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session}`,
    },
    body: JSON.stringify(body),
  })
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Boards through the composed team routes', () => {
  beforeAll(async () => {
    await connectDb()
    await ensureBoardIndexes()
    const now = new Date('2026-01-01T00:00:00Z')

    await users().insertOne({
      _id: EDITOR,
      email: 'editor@example.com',
      name: 'Test Editor',
      username: `editor-${EDITOR.toHexString()}`,
      avatarURL: '',
      language: 'en-US',
      createdAt: now,
      updatedAt: now,
    })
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
    session = await createUserSession(EDITOR.toHexString())
  })

  afterAll(async () => {
    await boards().deleteMany({ teamId: TEAM.toHexString() })
    await teams().deleteMany({ _id: TEAM })
    await users().deleteMany({ _id: EDITOR })
    await db().collection('user_sessions').deleteMany({ userId: EDITOR.toHexString() })
    await closeDb()
  })

  test('a board page larger than 4 KiB is created and revised', async () => {
    expect(html.length).toBeGreaterThan(16 * 1024)
    const created = await request('POST', '/boards', { title: 'Large page', html })

    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: string }
    const revised = await request('PATCH', `/boards/${id}`, { html: `${html}<footer />` })

    expect(revised.status).toBe(200)
    expect((await request('PUT', `/boards/${id}/position`, { before: null })).status).toBe(200)
  })
})
