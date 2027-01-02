import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useTeamScope } from '@/lib/test/doubles/team-scope'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { ObjectId } from 'mongodb'

const TEAM_ID = '64b5f1c2e4b0a1d2c3e4f501'
const MINUTE = 60_000
const T0 = Date.parse('2026-12-14T10:00:00.000Z')

type Call = {
  _id: ObjectId
  teamId: string
  userId: string
  month: string
  leaseUntil: Date
  chargedMs: number
  endedAt?: Date
  usage?: Record<string, number>
}

const calls = new Map<string, Call>()
/** What the entitlements service answers, given the seconds the team has used. */
let entitled: (usedSeconds: number) => object

/** A service that allows this many minutes a month. */
const monthly = (minutes: number) => (usedSeconds: number) => ({
  limitSeconds: minutes * 60,
  ...(usedSeconds < minutes * 60
    ? { allowed: true }
    : { allowed: false, code: 'voice_minutes_exhausted', message: 'Used up.' }),
})
const unsubscribed = () => ({
  allowed: false,
  code: 'subscription_required',
  message: 'Subscribe first.',
})

const callsCollection = {
  insertOne(doc: Call) {
    calls.set(doc._id.toHexString(), { ...doc })

    return Promise.resolve()
  },
  deleteOne({ _id }: { _id: ObjectId }) {
    calls.delete(_id.toHexString())

    return Promise.resolve()
  },
  findOne({ _id, teamId, userId }: { _id: ObjectId; teamId: string; userId: string }) {
    const call = calls.get(_id.toHexString())

    return Promise.resolve(call?.teamId === teamId && call.userId === userId ? { ...call } : null)
  },
  updateOne(
    filter: { _id: ObjectId; leaseUntil: Date; endedAt?: unknown },
    update: { $set: Partial<Call>; $inc?: { chargedMs: number } },
  ) {
    const call = calls.get(filter._id.toHexString())
    const matches =
      call?.leaseUntil.getTime() === filter.leaseUntil.getTime() &&
      !(filter.endedAt && call.endedAt)

    if (call && matches) {
      Object.assign(call, update.$set)
      call.chargedMs += update.$inc?.chargedMs ?? 0
    }

    return Promise.resolve({ matchedCount: matches ? 1 : 0 })
  },
  aggregate: ([{ $match }]: [{ $match: { teamId: string; month: string } }]) => ({
    toArray: () => {
      const ms = [...calls.values()]
        .filter((call) => call.teamId === $match.teamId && call.month === $match.month)
        .reduce((sum, call) => sum + call.chargedMs, 0)

      return Promise.resolve([{ ms }])
    },
  }),
}

useDb({
  db: () => ({ collection: () => callsCollection }),
})

let sendable = true
let targetConversation: Record<string, unknown> = {}
const bots = new Map<string, Record<string, unknown>>()
const teamMembers = new Set<string>(['user-1', 'user-2'])

useTeamScope({
  assertConversationSendable: () =>
    Promise.resolve(sendable ? (targetConversation as never) : null),
})
useAgentDb({
  getConversationBySessionId: (id) => Promise.resolve((bots.get(id) ?? null) as never),
})
useIdentity({
  getTeamMembership: (uid, tid) =>
    Promise.resolve(tid === TEAM_ID && teamMembers.has(uid) ? ({ role: 'MEMBER' } as never) : null),
})

const { voiceCallsRoutes, voiceUsageRoutes } = await import('@/routes/voice-calls')

let userId = 'user-1'
const app = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('teamId', TEAM_ID as VerifiedTeamId)
  c.set('userId', userId)
  await next()
})
app.route('/voice-calls', voiceCallsRoutes)
app.route('/voice-usage', voiceUsageRoutes)
app.onError(errorHandler)

const realFetch = globalThis.fetch
const realVoice = config.voice
const realBillingUrl = config.box.billingUrl
const realEntitlementsUrl = config.entitlementsUrl

type MintRequest = {
  uses: number
  expireTime: string
  newSessionExpireTime: string
  fieldMask: string
  bidiGenerateContentSetup: Record<string, unknown> & {
    model: string
    tools: { functionDeclarations: unknown[] }[]
  }
}
let minted: { url: string; key: string | null; body: MintRequest }[] = []
let mintFails = false

beforeEach(() => {
  setSystemTime(new Date(T0))
  calls.clear()
  entitled = () => ({ allowed: true })
  config.entitlementsUrl = 'http://entitlements.test'
  sendable = true
  targetConversation = {}
  bots.clear()
  teamMembers.clear()
  teamMembers.add('user-1')
  teamMembers.add('user-2')
  userId = 'user-1'
  minted = []
  mintFails = false
  config.voice = {
    openaiBaseUrl: 'https://api.openai.com/v1',
    live: { geminiApiKey: 'gemini-test', model: 'gemini-4-live', callMaxMinutes: 30 },
  }
  config.box.billingUrl = undefined
  globalThis.fetch = ((url: string, init: RequestInit) => {
    const ask = `http://entitlements.test/teams/${TEAM_ID}/allowed/live-voice?usedSeconds=`

    if (url.startsWith(ask))
      return Promise.resolve(Response.json(entitled(Number(url.slice(ask.length)))))
    minted.push({
      url,
      key: new Headers(init.headers).get('x-goog-api-key'),
      body: JSON.parse(init.body as string) as MintRequest,
    })

    return Promise.resolve(
      mintFails
        ? Response.json({ error: { code: 500 } }, { status: 500 })
        : Response.json({ name: `auth_tokens/t${String(minted.length)}` }),
    )
  }) as typeof fetch
})

afterEach(() => {
  setSystemTime()
  globalThis.fetch = realFetch
  config.voice = realVoice
  config.box.billingUrl = realBillingUrl
  config.entitlementsUrl = realEntitlementsUrl
})

const post = (path: string, body: unknown = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const start = () => post('/voice-calls', { sessionId: 'session-1' })

async function started() {
  const res = await start()

  expect(res.status).toBe(201)

  return (await res.json()) as {
    callId: string
    expiresAt: string
    remainingSeconds: number | null
  }
}

const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code
const later = (minutes: number) => setSystemTime(new Date(Date.now() + minutes * MINUTE))
const iso = (minutes: number) => new Date(T0 + minutes * MINUTE).toISOString()

describe('POST /teams/:teamId/voice-calls', () => {
  test('mints a single-use token that locks the setup and expires with a five-minute lease', async () => {
    const res = await start()
    const body = (await res.json()) as Record<string, unknown> & { callId: string }

    expect(res.status).toBe(201)
    expect(body).toEqual({
      callId: expect.stringMatching(/^[\da-f]{24}$/),
      token: 'auth_tokens/t1',
      websocketUrl:
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
      model: 'models/gemini-4-live',
      expiresAt: iso(5),
      remainingSeconds: null,
    })
    const [{ url, key, body: request }] = minted as [(typeof minted)[number]]

    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/auth_tokens')
    expect(key).toBe('gemini-test')
    expect(request.uses).toBe(1)
    expect(request.expireTime).toBe(iso(5))
    expect(request.newSessionExpireTime).toBe(iso(1))
    const setup = request.bidiGenerateContentSetup

    expect(setup.model).toBe('models/gemini-4-live')
    expect(setup.generationConfig).toEqual({ responseModalities: ['AUDIO'] })
    expect(setup.tools).toHaveLength(1)
    expect(setup.tools[0]?.functionDeclarations).toEqual([
      expect.objectContaining({ name: 'ask_nuphos', behavior: 'NON_BLOCKING' }),
    ])
    // Every field the token sets is locked; session resumption stays the client's.
    expect(request.fieldMask.split(',')).toEqual(Object.keys(setup))
    expect(setup.sessionResumption).toBeUndefined()
    expect(calls.get(body.callId)?.chargedMs).toBe(5 * MINUTE)
  })

  test('is unavailable without a Gemini key, and passes on a refusal by the entitlements service', async () => {
    config.voice = { openaiBaseUrl: 'https://api.openai.com/v1' }
    expect((await start()).status).toBe(503)

    config.voice = realVoiceWithLive()
    entitled = unsubscribed
    const refused = await start()

    expect(refused.status).toBe(402)
    expect(await code(refused)).toBe('subscription_required')
    expect(calls.size).toBe(0)
    expect(minted).toHaveLength(0)
  })

  test('needs a conversation the caller can send to', async () => {
    expect((await post('/voice-calls', {})).status).toBe(400)
    sendable = false
    expect((await start()).status).toBe(404)
    expect(minted).toHaveLength(0)
  })

  const botDoc = (over: Record<string, unknown> = {}) => ({
    sessionId: 'bot-1',
    teamId: TEAM_ID,
    userId: 'user-1',
    avatar: '01',
    ...over,
  })

  const botChatDoc = (over: Record<string, unknown> = {}) => ({
    sessionId: 'chat-1',
    kind: 'channel',
    userId: 'user-1',
    teamId: TEAM_ID,
    agentSessionIds: ['bot-1'],
    ...over,
  })

  test('allows 1:1 Bot chats for own Bots and teammates’ public Bots', async () => {
    targetConversation = botChatDoc()
    bots.set('bot-1', botDoc())
    expect((await start()).status).toBe(201)

    targetConversation = botChatDoc({
      sessionId: 'chat-2',
      agentSessionIds: ['bot-2'],
      guestAgentIds: ['bot-2'],
    })
    bots.set('bot-2', botDoc({ sessionId: 'bot-2', userId: 'user-2', public: true }))
    expect((await start()).status).toBe(201)
    expect(minted).toHaveLength(2)
  })

  test('rejects group chats before minting a token', async () => {
    for (const group of [
      botChatDoc({ group: true }),
      botChatDoc({ agentSessionIds: ['bot-1', 'bot-2'] }),
      botChatDoc({ participantIds: ['user-2'] }),
    ]) {
      targetConversation = group
      const res = await start()

      expect(res.status).toBe(409)
      expect(await code(res)).toBe('voice_call_unsupported')
    }
    expect(minted).toHaveLength(0)
  })

  test('rejects missing, cross-team, channel-typed, archived, removed-owner, and private guest Bots', async () => {
    targetConversation = botChatDoc()
    // Missing Bot
    expect((await start()).status).toBe(403)

    // Cross-team Bot
    bots.set('bot-1', botDoc({ teamId: '64b5f1c2e4b0a1d2c3e4f599' }))
    expect((await start()).status).toBe(403)

    // Channel-typed agentSessionIds[0]
    bots.set('bot-1', botDoc({ kind: 'channel' }))
    expect((await start()).status).toBe(403)

    // Archived Bot
    bots.set('bot-1', botDoc({ archivedAt: new Date() }))
    expect((await start()).status).toBe(403)

    // Private guest Bot
    targetConversation = botChatDoc({
      sessionId: 'chat-2',
      agentSessionIds: ['bot-2'],
      guestAgentIds: ['bot-2'],
    })
    bots.set('bot-2', botDoc({ sessionId: 'bot-2', userId: 'user-2', public: false }))
    const priv = await start()

    expect(priv.status).toBe(403)
    expect(await code(priv)).toBe('bot_unavailable')

    // Removed Bot owner
    bots.set('bot-2', botDoc({ sessionId: 'bot-2', userId: 'user-2', public: true }))
    teamMembers.delete('user-2')
    expect((await start()).status).toBe(403)
    expect(minted).toHaveLength(0)
  })

  test('removes the call when the token cannot be minted', async () => {
    mintFails = true
    const res = await start()

    expect(res.status).toBe(503)
    expect(calls.size).toBe(0)
  })
})

function realVoiceWithLive() {
  return {
    openaiBaseUrl: 'https://api.openai.com/v1',
    live: { geminiApiKey: 'gemini-test', model: 'gemini-4-live', callMaxMinutes: 30 },
  }
}

describe('monthly limit', () => {
  test('tells the service what was used before each stretch, and stops once it refuses', async () => {
    entitled = monthly(8)
    const { callId, remainingSeconds } = await started()

    expect(remainingSeconds).toBe(3 * 60)
    later(4)
    // Five minutes used so far, so the next stretch is granted whole.
    const renewed = await post(`/voice-calls/${callId}/renew`)

    expect(await renewed.json()).toMatchObject({ expiresAt: iso(9), remainingSeconds: 0 })
    later(4)
    const refused = await post(`/voice-calls/${callId}/renew`)

    expect(refused.status).toBe(402)
    expect(await code(refused)).toBe('voice_minutes_exhausted')
    // The refused stretch charged nothing and left the running one as it was.
    expect(calls.get(callId)).toMatchObject({
      chargedMs: 10 * MINUTE,
      leaseUntil: new Date(iso(9)),
    })
    expect((await start()).status).toBe(402)
    expect(calls.size).toBe(1)
  })

  test('calls started at the same moment cannot together pass the limit', async () => {
    entitled = monthly(10)
    const statuses = (await Promise.all([1, 2, 3, 4].map(() => start()))).map((res) => res.status)

    expect(statuses).toEqual([402, 402, 402, 402])
    expect(calls.size).toBe(0)
  })
})

describe('renew and end', () => {
  test('a renewal extends the call, within the longest a call may last', async () => {
    config.voice.live!.callMaxMinutes = 7
    const { callId } = await started()

    later(4)
    const renewed = await post(`/voice-calls/${callId}/renew`)

    expect(await renewed.json()).toMatchObject({
      callId,
      token: 'auth_tokens/t2',
      expiresAt: iso(7),
    })
    // The new token is charged for all of its time, the minute it shares with the last one too.
    expect(calls.get(callId)?.chargedMs).toBe(8 * MINUTE)
    later(2)
    const refused = await post(`/voice-calls/${callId}/renew`)

    expect(refused.status).toBe(409)
    expect(await code(refused)).toBe('voice_call_too_long')
    expect(minted).toHaveLength(2)
  })

  test('a renewal whose token cannot be minted charges nothing', async () => {
    const { callId } = await started()

    later(4)
    mintFails = true
    expect((await post(`/voice-calls/${callId}/renew`)).status).toBe(503)
    expect(calls.get(callId)).toMatchObject({
      chargedMs: 5 * MINUTE,
      leaseUntil: new Date(iso(5)),
    })
    mintFails = false
    expect((await post(`/voice-calls/${callId}/renew`)).status).toBe(200)
  })

  test('ending keeps the whole lease charged, since its token stays valid, and the reported totals', async () => {
    const { callId } = await started()
    const ended = await post(`/voice-calls/${callId}/end`, {
      usage: { totalTokenCount: 1200, promptTokensDetails: [{ modality: 'AUDIO' }] },
    })

    expect(await ended.json()).toEqual({ chargedSeconds: 300 })
    expect(calls.get(callId)).toMatchObject({
      chargedMs: 5 * MINUTE,
      usage: { totalTokenCount: 1200 },
    })
    later(1)
    expect(await (await post(`/voice-calls/${callId}/end`)).json()).toEqual({ chargedSeconds: 300 })
    expect((await post(`/voice-calls/${callId}/renew`)).status).toBe(409)
  })

  test('only the caller who started a call can renew or end it', async () => {
    const { callId } = await started()

    userId = 'user-2'
    expect((await post(`/voice-calls/${callId}/renew`)).status).toBe(404)
    expect((await post(`/voice-calls/${callId}/end`)).status).toBe(404)
    expect((await post('/voice-calls/not-an-id/end')).status).toBe(404)
  })
})

describe('GET /teams/:teamId/voice-usage', () => {
  test("reports this month's use, the limit and when it resets", async () => {
    entitled = monthly(45)
    config.box.billingUrl = 'https://billing.example.com'
    const { callId } = await started()

    later(2)
    await post(`/voice-calls/${callId}/end`)

    expect(await (await app.request('/voice-usage')).json()).toEqual({
      available: true,
      subscribed: true,
      usedSeconds: 300,
      limitSeconds: 45 * 60,
      resetsAt: '2027-01-01T00:00:00.000Z',
      billingUrl: 'https://billing.example.com',
    })
  })

  test('reports an unlimited team, one without a plan and a server without live voice', async () => {
    expect(await (await app.request('/voice-usage')).json()).toMatchObject({
      available: true,
      subscribed: true,
      limitSeconds: null,
    })
    entitled = unsubscribed
    expect(await (await app.request('/voice-usage')).json()).toMatchObject({
      subscribed: false,
      limitSeconds: null,
    })
    config.voice = { openaiBaseUrl: 'https://api.openai.com/v1' }
    expect(await (await app.request('/voice-usage')).json()).toMatchObject({
      available: false,
      usedSeconds: 0,
    })
  })
})
