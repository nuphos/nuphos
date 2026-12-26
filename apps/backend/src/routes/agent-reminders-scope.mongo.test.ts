// Which reminders a limited caller reaches, against a real MongoDB: an agent token
// limited to one team, and a conversation's own turn. Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { createReminder, reminders, setupReminderIndexes } from '@/lib/agent/reminders'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { runInTokenTeamScope } from '@/lib/identity/token-team-scope'
import { agentRemindersRoutes, teamAgentRemindersRoutes } from '@/routes/agent-reminders'

import type { AuthVariables } from '@/middleware/auth'

const userId = new ObjectId().toHexString()
const teamA = new ObjectId()
const teamB = new ObjectId()
const sessionA = `scope-test-a-${teamA.toHexString()}`
const sessionA2 = `scope-test-a2-${teamA.toHexString()}`
const sessionB = `scope-test-b-${teamB.toHexString()}`
const dueAt = () => new Date(Date.now() + 86_400_000).toISOString()

/** An agent token of the person, limited to team A. */
const tokenApp = new Hono<{ Variables: AuthVariables }>()

tokenApp.use('*', async (c, next) => {
  c.set('userId', userId)

  return runInTokenTeamScope(teamA.toHexString(), next)
})
tokenApp.route('/agent/reminders', agentRemindersRoutes)
tokenApp.onError(errorHandler)

/** The person signed in, with no limit. */
const sessionApp = new Hono<{ Variables: AuthVariables }>()

sessionApp.use('*', async (c, next) => {
  c.set('userId', userId)
  await next()
})
sessionApp.route('/agent/reminders', agentRemindersRoutes)
sessionApp.onError(errorHandler)

/** A turn of conversation `sessionA`, as the conversation principal is under /teams/:teamId. */
const turnApp = new Hono<{ Variables: AuthVariables }>()
const turnScoped = new Hono<{ Variables: AuthVariables }>()

turnApp.use('/teams/:teamId/*', async (c, next) => {
  c.set('userId', userId)
  ;(c as unknown as { set(k: string, v: unknown): void }).set('teamId', c.req.param('teamId'))
  ;(c as unknown as { set(k: string, v: unknown): void }).set('conversationAgent', {
    sessionId: sessionA,
  })
  await next()
})
turnScoped.route('/agent-reminders', teamAgentRemindersRoutes)
turnApp.route('/teams/:teamId', turnScoped)
turnApp.onError(errorHandler)

const seedReminder = async (
  teamId: ObjectId,
  sessionId: string,
  extra: { dedupeKey?: string; text?: string } = {},
) =>
  (
    await createReminder({
      userId,
      teamId: teamId.toHexString(),
      sessionId,
      text: extra.text ?? `in ${sessionId}`,
      dueAt: dueAt(),
      ...(extra.dedupeKey ? { dedupeKey: extra.dedupeKey } : {}),
    })
  ).reminder

const create = (dedupeKey: string) =>
  turnApp.request(`/teams/${teamA.toHexString()}/agent-reminders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'mine', dueAt: dueAt(), dedupeKey }),
  })

const teamDoc = (id: ObjectId) => ({
  _id: id,
  name: `scope-${id.toHexString()}`,
  avatarUrl: '',
  ownerID: new ObjectId(userId),
  contactEmails: [],
  createdAt: new Date(),
  updatedAt: new Date(),
  members: [{ userId: new ObjectId(userId), role: 'ADMIN', joinedAt: new Date() }],
})
const conversationDoc = (sessionId: string, teamId: ObjectId) => ({
  sessionId,
  teamId: teamId.toHexString(),
  userId,
  title: sessionId,
  firstMessage: 'hi',
  messageCount: 0,
  createdAt: new Date(),
  lastActiveAt: new Date(),
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('reminder scope for limited callers', () => {
  beforeAll(async () => {
    await connectDb()
    await setupReminderIndexes()
    await teams().insertMany([teamDoc(teamA), teamDoc(teamB)] as never)
    await agentConversations().insertMany([
      conversationDoc(sessionA, teamA),
      conversationDoc(sessionA2, teamA),
      conversationDoc(sessionB, teamB),
    ] as never)
  })
  beforeEach(async () => {
    await reminders().deleteMany({ userId })
  })
  afterAll(async () => {
    await reminders().deleteMany({ userId })
    await agentConversations().deleteMany({ sessionId: { $in: [sessionA, sessionA2, sessionB] } })
    await teams().deleteMany({ _id: { $in: [teamA, teamB] } })
    await closeDb()
  })

  describe('an agent token limited to one team', () => {
    test('lists only that team’s reminders when it names no team', async () => {
      const inA = await seedReminder(teamA, sessionA)

      await seedReminder(teamB, sessionB)
      const res = await tokenApp.request('/agent/reminders')
      const body = (await res.json()) as { reminders: { id: string; teamId: string }[] }

      expect(res.status).toBe(200)
      expect(body.reminders.map((r) => r.id)).toEqual([inA._id.toHexString()])
    })

    test('cannot read a reminder of another team', async () => {
      const inB = await seedReminder(teamB, sessionB)

      expect((await tokenApp.request(`/agent/reminders/${inB._id.toHexString()}`)).status).toBe(404)
    })

    test('cannot cancel a reminder of another team', async () => {
      const inB = await seedReminder(teamB, sessionB)
      const res = await tokenApp.request(`/agent/reminders/${inB._id.toHexString()}`, {
        method: 'DELETE',
      })

      expect(res.status).toBe(404)
      expect((await reminders().findOne({ _id: inB._id }))?.status).toBe('pending')
    })

    test('still reads and cancels its own team’s reminder', async () => {
      const inA = await seedReminder(teamA, sessionA)
      const path = `/agent/reminders/${inA._id.toHexString()}`

      expect((await tokenApp.request(path)).status).toBe(200)
      expect((await tokenApp.request(path, { method: 'DELETE' })).status).toBe(200)
    })
  })

  test('the person signed in still lists reminders of all their teams', async () => {
    await seedReminder(teamA, sessionA)
    await seedReminder(teamB, sessionB)
    const res = await sessionApp.request('/agent/reminders')

    expect(((await res.json()) as { reminders: unknown[] }).reminders).toHaveLength(2)
  })

  describe('a dedupeKey a turn reuses', () => {
    test('answers 409, without the reminder of a conversation in another team', async () => {
      await seedReminder(teamB, sessionB, { dedupeKey: 'shared-key', text: 'team B secret' })
      const res = await create('shared-key')
      const raw = await res.text()

      expect(res.status).toBe(409)
      expect(raw).not.toContain('team B secret')
      expect(raw).not.toContain(sessionB)
    })

    test('answers 409, without the reminder of another conversation in the same team', async () => {
      await seedReminder(teamA, sessionA2, { dedupeKey: 'sibling-key', text: 'sibling text' })
      const res = await create('sibling-key')

      expect(res.status).toBe(409)
      expect(await res.text()).not.toContain('sibling text')
    })

    test('a retry in the same conversation still returns its own reminder', async () => {
      const first = await create('retry-key')
      const second = await create('retry-key')
      const a = (await first.json()) as { id: string }
      const b = (await second.json()) as { id: string }

      expect(first.status).toBe(201)
      expect(second.status).toBe(200)
      expect(b.id).toBe(a.id)
    })
  })
})
