import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { architectureDiagrams } from '@/models'

import { architectureDiagramsRoutes } from './architecture-diagrams'

import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const EDITOR = new ObjectId()
const path = `/teams/${TEAM.toHexString()}/architecture-diagrams`
const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', EDITOR.toHexString())
  await next()
})
scoped.use('*', requireTeamMember())
scoped.route('/architecture-diagrams', architectureDiagramsRoutes)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

type Doc = { id: string; nodes: { id: string }[]; updatedAt: string; error?: { code: string } }

async function request(method: string, url: string, body?: object) {
  const response = await app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  return { status: response.status, body: (await response.json()) as Doc }
}

const node = (id: string) => ({ id, label: id, position: { x: 0, y: 0 } })

describe.skipIf(!process.env.TEST_MONGODB_URI)('architecture diagram saves on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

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
    await architectureDiagrams().deleteMany({ teamId: TEAM })
    await teams().deleteMany({ _id: TEAM })
    await closeDb()
  })

  test('a save that names an outdated updatedAt is refused and changes nothing', async () => {
    const created = await request('POST', path, { name: 'Prod' })
    const url = `${path}/${created.body.id}`
    const seen = `?updatedAt=${encodeURIComponent(created.body.updatedAt)}`

    // The lock has millisecond resolution.
    await Bun.sleep(2)
    expect((await request('PUT', url + seen, { nodes: [node('first')] })).status).toBe(200)
    const stale = await request('PUT', url + seen, { nodes: [node('second')] })

    expect([stale.status, stale.body.error?.code]).toEqual([409, 'diagram_conflict'])
    expect((await request('GET', url)).body.nodes.map((n) => n.id)).toEqual(['first'])

    // Without it the save still replaces, as older clients expect.
    expect((await request('PUT', url, { nodes: [node('old')] })).status).toBe(200)
    expect((await request('PUT', `${path}/${new ObjectId()}${seen}`, {})).status).toBe(404)
  })
})
