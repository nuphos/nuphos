// The lease, the connect routes and the key's lifetime against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { sealers } from '@/lib/byos/secrets'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useIdentity } from '@/lib/test/doubles/identity'
import { whatsappRoutes } from '@/routes/whatsapp'

import { renewLease, saveProgress, scan } from './poller'
import { whatsappAgents } from './store'

import type { WhatsAppAgent } from './store'
import type { AuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId().toHexString()
const MEMBER = 'member-user'
const OUTSIDER = 'outsider-user'
const KEY = 'whatsapp-key-not-real'
let viewer = MEMBER

useAuthMiddleware({
  requireAuth: async (c, next) => {
    c.set('userId', viewer)
    await next()
  },
})
useIdentity({
  getTeamMembership: async (userId, teamId) =>
    teamId === TEAM && userId === MEMBER ? ({ role: 'MEMBER' } as never) : null,
})

const app = new Hono<{ Variables: AuthVariables }>()

app.route('/whatsapp', whatsappRoutes)
app.onError(errorHandler)

const put = (apiKey = KEY, teamId = TEAM) =>
  app.request('/whatsapp', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ teamId, apiKey }),
  })
const stored = () => whatsappAgents().findOne({ teamId: TEAM, userId: MEMBER })

/** The fake agent API: every poll waits until its caller aborts, like an empty long poll. */
function fakeAgentApi(status = 204) {
  return spyOn(globalThis, 'fetch').mockImplementation(((_url: unknown, init?: RequestInit) =>
    init?.signal
      ? new Promise((_, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        )
      : Promise.resolve(new Response(null, { status }))) as unknown as typeof fetch)
}

async function insertAgent(over: Partial<WhatsAppAgent> = {}): Promise<WhatsAppAgent> {
  const agent: WhatsAppAgent = {
    _id: new ObjectId(),
    teamId: TEAM,
    userId: MEMBER,
    token: sealers.whatsapp.seal(KEY),
    sessionId: 'session-1',
    createdAt: new Date(),
    ...over,
  }

  await whatsappAgents().insertOne(agent)

  return agent
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('WhatsApp agents on a real database', () => {
  beforeAll(async () => {
    process.env.LINODE_BYOK_ENCRYPTION_KEY = '00'.repeat(32)
    await connectDb()
  })
  beforeEach(async () => {
    viewer = MEMBER
    await whatsappAgents().deleteMany({})
  })
  afterAll(async () => {
    await whatsappAgents().deleteMany({})
    await closeDb()
  })

  test('two scans at once leave one claimant per agent', async () => {
    const fetchSpy = fakeAgentApi()
    const agent = await insertAgent()

    await Promise.all([scan(), scan()])
    await new Promise((r) => setTimeout(r, 50))
    expect(fetchSpy.mock.calls).toHaveLength(1)
    expect((await whatsappAgents().findOne({ _id: agent._id }))?.leaseOwner).toBeString()
    fetchSpy.mockRestore()
  })

  test('a live lease is left alone, a lapsed one is taken over', async () => {
    const fetchSpy = fakeAgentApi()
    const held = await insertAgent({
      teamId: new ObjectId().toHexString(),
      leaseOwner: 'other-instance',
      leaseUntil: new Date(Date.now() + 60_000),
    })
    const lapsed = await insertAgent({
      teamId: new ObjectId().toHexString(),
      leaseOwner: 'other-instance',
      leaseUntil: new Date(Date.now() - 1000),
    })

    await scan()
    expect((await whatsappAgents().findOne({ _id: held._id }))?.leaseOwner).toBe('other-instance')
    expect((await whatsappAgents().findOne({ _id: lapsed._id }))?.leaseOwner).not.toBe(
      'other-instance',
    )
    fetchSpy.mockRestore()
  })

  test('the loop stops renewing once another instance holds the lease or the agent is revoked', async () => {
    const agent = await insertAgent()

    await whatsappAgents().updateOne({ _id: agent._id }, { $set: { leaseOwner: 'other-instance' } })
    expect(await renewLease(agent)).toBe(false)
  })

  test('progress is written only while this instance holds the lease', async () => {
    const agent = await insertAgent({ leaseOwner: 'me' })
    const mine = new AbortController()

    await saveProgress({ _id: agent._id, leaseOwner: 'me' }, mine, { offset: '7' })
    expect(mine.signal.aborted).toBe(false)
    expect((await whatsappAgents().findOne({ _id: agent._id }))?.offset).toBe('7')

    await whatsappAgents().updateOne({ _id: agent._id }, { $set: { leaseOwner: 'other' } })
    await saveProgress({ _id: agent._id, leaseOwner: 'me' }, mine, { offset: '9' })
    expect(mine.signal.aborted).toBe(true)
    expect((await whatsappAgents().findOne({ _id: agent._id }))?.offset).toBe('7')
  })

  test('a reconnect hands the agent over and stops the old loop', async () => {
    const fetchSpy = fakeAgentApi(204)
    const agent = await insertAgent()

    fetchSpy.mockImplementation((() =>
      Promise.resolve(new Response(null, { status: 204 }))) as never)
    await whatsappAgents().updateOne({ _id: agent._id }, { $set: { leaseOwner: 'me' } })
    expect((await put('another-key')).status).toBe(200)
    const after = await stored()

    expect(after?.leaseOwner).toBe('reconnect')
    expect(after?.leaseUntil).toBeUndefined()
    expect(await renewLease(agent)).toBe(false)
    expect(sealers.whatsapp.open(after?.token as never)).toBe('another-key')
    fetchSpy.mockRestore()
  })

  test('the same key keeps its place in the feed, a new key starts clean', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((() =>
      Promise.resolve(new Response(null, { status: 204 }))) as never)

    await insertAgent({ offset: '7', peer: '491', lastMessageId: 'm1' })
    await put()
    expect(await stored()).toMatchObject({ offset: '7', peer: '491', lastMessageId: 'm1' })
    await put('another-key')
    const fresh = await stored()

    expect(fresh?.offset).toBeUndefined()
    expect(fresh?.peer).toBeUndefined()
    expect(fresh?.lastMessageId).toBeUndefined()
    fetchSpy.mockRestore()
  })

  test('the connect check resumes at the stored offset', async () => {
    const urls: string[] = []
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((url: string) => {
      urls.push(url)

      return Promise.resolve(new Response(null, { status: 204 }))
    }) as never)

    await insertAgent({ offset: '7' })
    await put()
    expect(urls[0]).toContain('offset=7')
    fetchSpy.mockRestore()
  })

  test('a disconnect stops the loop and removes the sealed key', async () => {
    const agent = await insertAgent({ leaseOwner: 'me' })
    const response = await app.request(`/whatsapp?teamId=${TEAM}`, { method: 'DELETE' })

    expect(response.status).toBe(200)
    expect(await stored()).toBeNull()
    expect(await renewLease(agent)).toBe(false)
  })

  test('a member who left the team loses the agent and its key at the next renewal', async () => {
    const agent = await insertAgent({ userId: OUTSIDER })

    expect(await renewLease(agent)).toBe(false)
    expect(await whatsappAgents().findOne({ _id: agent._id })).toBeNull()
  })

  test('the status never carries the key, and a non-member is refused', async () => {
    await insertAgent()
    const status = await app.request(`/whatsapp?teamId=${TEAM}`)
    const text = await status.text()

    expect(JSON.parse(text)).toEqual({ connected: true, invalid: false })
    expect(text).not.toContain(KEY)
    viewer = OUTSIDER
    const refused = await app.request(`/whatsapp?teamId=${TEAM}`)

    expect(refused.status).toBe(400)
    expect(await refused.text()).not.toContain(KEY)
    expect((await put()).status).toBe(400)
  })

  test('a rejected key is refused without echoing it', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((() =>
      Promise.resolve(new Response('{}', { status: 401 }))) as never)
    const response = await put()

    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain(KEY)
    expect(await stored()).toBeNull()
    fetchSpy.mockRestore()
  })
})
