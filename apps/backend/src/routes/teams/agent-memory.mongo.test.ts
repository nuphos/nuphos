// Turning a team's agent memory off through Hono against a real MongoDB (nuphos/nuphos#7802): only an
// administrator can, the team then reports it and a turn resolves memory-off, and turning it on undoes it.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { resolveTurnProvider } from '@/lib/agent/memory-slots/runtime'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'

import { registerAgentMemoryRoute } from './agent-memory'

import type { TeamAuthVariables } from '@/middleware/auth'

type TeamBody = { capabilities: { memory: boolean } }

const TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  c.set('userEmail', 'admin@example.com')
  await next()
})
scoped.use('*', requireTeamMember())
registerAgentMemoryRoute(scoped)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

const put = (actor: ObjectId, enabled: boolean) =>
  app.request(`/teams/${TEAM.toHexString()}/agent-memory`, {
    method: 'PUT',
    headers: { 'x-test-user': actor.toHexString(), 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
const turn = () => resolveTurnProvider({ memoryProvider: 'native' }, { teamId: TEAM.toHexString() })

describe.skipIf(!process.env.TEST_MONGODB_URI)('agent memory switch', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      ownerID: ADMIN,
      members: [
        { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
        { userId: EDITOR, role: 'EDITOR', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    } as never)
  })
  afterAll(async () => {
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('memory is on until an administrator turns it off, and an editor cannot', async () => {
    expect((await turn()).kind).not.toBe('disabled')

    expect((await put(EDITOR, false)).status).toBe(403)
    expect((await turn()).kind).not.toBe('disabled')

    const off = await put(ADMIN, false)

    expect(off.status).toBe(200)
    expect(((await off.json()) as TeamBody).capabilities.memory).toBe(false)
    expect(await turn()).toEqual({ kind: 'disabled', providerId: 'native', reason: 'team_off' })
  })

  test('turning it back on gives the team its memory again', async () => {
    const on = await put(ADMIN, true)

    expect(on.status).toBe(200)
    expect(((await on.json()) as TeamBody).capabilities.memory).toBe(true)
    expect((await turn()).kind).not.toBe('disabled')
    expect((await teams().findOne({ _id: TEAM }))?.memoryOff).toBeUndefined()
  })
})
