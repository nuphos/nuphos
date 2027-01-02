// Moving a conversation under another one, over the real routes and database: by the
// person in the app, by a conversation with set_thread_parent, and by an agent token.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { getSessionBypass } from '@/lib/agent/auto-mode/store'
import { claimBotAvatar } from '@/lib/agent/db/maintenance'
import { agentConversations } from '@/lib/agent/db/shared'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { closeDb, connectDb, db } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { cliTokens, mintCliToken } from '@/lib/identity/cli-tokens'
import { createUserSession } from '@/lib/identity/sessions'
import { teams, users } from '@/lib/identity/shared'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { agent } from '@/routes/agent'
import { agentSessions } from '@/routes/agent-sessions'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import type { AgentConversation } from '@/lib/agent/db'

useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })

const PERSON = new ObjectId()
const TEAM = new ObjectId()
const userId = PERSON.toHexString()
const teamId = TEAM.toHexString()
const [CALLER, THREAD, CHILD, TARGET, BOT, OTHER_OWNER, OTHER_TEAM] = Array.from(
  { length: 7 },
  () => randomUUID(),
) as [string, string, string, string, string, string, string]
const tokens = { person: '', agent: '', conversation: '', thread: '' }
const NONE = { uptimeKumaInstanceIds: [], githubInstallationIds: [] }
// Of the tests where two requests meet; one of them starts up to 39 ms later.
const ROUNDS = 80
const ONE = { ...NONE, uptimeKumaInstanceIds: ['kuma-a'] }

const app = new Hono()

app.route('/agent', agent)
app.route('/agent-sessions', agentSessions)
app.onError(errorHandler)

async function store(sessionId: string, more: Record<string, unknown> = {}) {
  const now = new Date()

  await agentConversations().insertOne({
    teamId,
    userId,
    title: 'Fictional',
    createdAt: now,
    lastActiveAt: now,
    sessionId,
    credentialAccess: NONE,
    ...more,
  } as unknown as AgentConversation)
}

/** As `store`, for a row with no team at all. */
async function storeTeamless(sessionId: string, more: Record<string, unknown> = {}) {
  await store(sessionId, more)
  await agentConversations().updateOne({ sessionId }, { $unset: { teamId: '' } })
}

const modes = () => db().collection('auto_mode_authorizations')
const fullAccess = (conversationId: string) =>
  modes().insertOne({ conversationId, userId, bypass: true })
const parentOf = async (sessionId: string) =>
  (await agentConversations().findOne({ sessionId }))?.parentSessionId ?? null

/** What a turn of the conversation may use: the check its credential requests pass, and its mode. */
async function access(sessionId: string) {
  const selected = await getAgentCredentialAccess({ userId, sessionId } as never, teamId)

  return {
    monitors: selected.uptimeKumaInstanceIds,
    fullAccess: await getSessionBypass(sessionId, userId),
  }
}

type Answer = { ok: boolean; said: string }
type Move = (sessionId: string, parent: string | null) => Promise<Answer>

const overRest =
  (who: 'person' | 'agent', method = 'PUT'): Move =>
  async (sessionId, parentSessionId) => {
    const response = await app.request(
      `/agent/conversations/${sessionId}/parent?teamId=${teamId}`,
      {
        method,
        headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
        ...(method === 'PUT' && { body: JSON.stringify({ parentSessionId, teamId }) }),
      },
    )

    return { ok: response.status === 200, said: `${response.status} ${await response.text()}` }
  }

/** Makes a Task a Bot, or takes a Bot's face away. */
async function face(who: 'person' | 'agent', sessionId: string, wears: boolean) {
  const response = await app.request(
    `/agent/conversations/${sessionId}/${wears ? 'bot' : 'avatar'}?teamId=${teamId}`,
    {
      method: wears ? 'POST' : 'PATCH',
      headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(wears ? {} : { avatar: null, teamId }),
    },
  )

  return { status: response.status, said: await response.text() }
}

/** `set_thread_parent`, called by CALLER unless said otherwise. */
const toolOf =
  (caller: 'conversation' | 'thread'): Move =>
  async (threadId, parentThreadId) => {
    const mine = caller === 'thread' ? THREAD : CALLER
    const response = await app.request(`/agent-sessions/${mine}/teams/${teamId}/mcp-tools`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens[caller]}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'set_thread_parent',
          arguments: { label: 'Move a thread', threadId, parentThreadId },
        },
      }),
    })
    const { result } = (await response.json()) as {
      result: { isError?: boolean; content: { text: string }[] }
    }

    return { ok: !result.isError, said: result.content[0]!.text }
  }
const overTool = toolOf('conversation')

const clear = async () => {
  await agentConversations().deleteMany({
    sessionId: { $in: [CALLER, THREAD, CHILD, TARGET, BOT, OTHER_OWNER, OTHER_TEAM] },
  })
  await modes().deleteMany({ userId })
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('moving a conversation', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await users().insertOne({
      _id: PERSON,
      email: `${userId}@example.com`,
      createdAt: now,
    } as never)
    await teams().insertOne({
      _id: TEAM,
      name: 'Moves',
      ownerID: PERSON,
      createdAt: now,
      members: [{ userId: PERSON, role: 'ADMINISTRATOR', joinedAt: now }],
    } as never)
    tokens.person = await createUserSession(userId, {})
    tokens.agent = (await mintCliToken({ kind: 'agent', userId, teamId, name: 'Helper' })).token
    const session = { userId, teamId, apiOrigin: 'http://localhost' }

    tokens.conversation = await mintPreviewMcpToken({ ...session, sessionId: CALLER })
    tokens.thread = await mintPreviewMcpToken({ ...session, sessionId: THREAD })
  })

  beforeEach(async () => {
    await clear()
    await store(CALLER)
  })

  afterAll(async () => {
    await clear()
    await cliTokens().deleteMany({ userId })
    await teams().deleteOne({ _id: TEAM })
    await users().deleteOne({ _id: PERSON })
    await closeDb()
  })

  /** The move is refused, and every conversation named keeps its parent and what it may use. */
  async function expectKept(move: Move, sessionId: string, parent: string | null, also = CALLER) {
    const read = async () => [
      await access(sessionId),
      await access(also),
      await parentOf(sessionId),
    ]
    const before = await read()
    const answer = await move(sessionId, parent)

    expect(await read()).toEqual(before)
    expect(answer.ok).toBe(false)
    expect(answer.said).toContain('whose credentials and mode')
  }

  async function expectMoved(move: Move, sessionId: string, parent: string | null) {
    expect(await move(sessionId, parent)).toMatchObject({ ok: true })
    expect(await parentOf(sessionId)).toBe(parent)
  }

  const agents: [string, Move][] = [
    ['set_thread_parent', overTool],
    ['an agent token', overRest('agent')],
  ]

  describe.each(agents)('by %s', (_who, move) => {
    test('under a Bot keeps the credentials and mode of the conversation', async () => {
      await store(BOT, { avatar: 'bot-1', credentialAccess: ONE })
      await fullAccess(BOT)
      await expectKept(move, CALLER, BOT)
    })

    test('under a conversation that is no Bot keeps them too', async () => {
      await store(TARGET, { credentialAccess: ONE })
      await fullAccess(TARGET)
      await expectKept(move, CALLER, TARGET)
    })

    test('of another thread, with one nested below it, keeps both', async () => {
      await store(BOT, { avatar: 'bot-1', credentialAccess: ONE })
      await store(THREAD)
      await store(CHILD, { parentSessionId: THREAD })
      await expectKept(move, THREAD, BOT, CHILD)
    })

    test('un-nesting does not bring back what the thread had on its own', async () => {
      await store(BOT, { avatar: 'bot-1' })
      await agentConversations().updateOne(
        { sessionId: CALLER },
        { $set: { parentSessionId: BOT, credentialAccess: ONE as never } },
      )
      await fullAccess(CALLER)
      await expectKept(move, CALLER, null)
    })

    test('un-nesting from a parent that has no team does not either', async () => {
      await storeTeamless(TARGET)
      await store(THREAD, { parentSessionId: TARGET, credentialAccess: ONE })
      await fullAccess(THREAD)
      await expectKept(move, THREAD, null)
    })

    test('nesting below a parent that has no team follows the same rule', async () => {
      await storeTeamless(TARGET, { credentialAccess: ONE })
      await store(THREAD, { parentSessionId: TARGET })
      await store(CHILD, { parentSessionId: TARGET })
      await store(BOT, { avatar: 'bot-1' })
      await expectKept(move, THREAD, BOT)
      await expectMoved(move, THREAD, CHILD)
      expect((await access(THREAD)).monitors).toEqual(['kuma-a'])
    })

    test('within one tree is done', async () => {
      await store(BOT, { avatar: 'bot-1', credentialAccess: ONE })
      await store(TARGET, { parentSessionId: BOT })
      await store(THREAD, { parentSessionId: BOT })
      await expectMoved(move, THREAD, TARGET)
      await expectMoved(move, THREAD, BOT)
    })

    test('of a Bot, which keeps its own wherever it is, is done', async () => {
      await store(BOT, { avatar: 'bot-1' })
      await store(TARGET, { credentialAccess: ONE })
      await expectMoved(move, BOT, TARGET)
      expect((await access(BOT)).monitors).toEqual([])
      await expectMoved(move, BOT, null)
    })

    test('un-nesting a thread that is not nested is done', async () => {
      await expectMoved(move, CALLER, null)
    })

    test('of a Bot, then taking its face away, keeps its credentials and mode', async () => {
      await store(BOT, { avatar: 'bot-1' })
      await store(TARGET, { credentialAccess: ONE })
      await fullAccess(TARGET)
      await expectMoved(move, BOT, TARGET)
      const answer = await face('agent', BOT, false)

      expect(answer.status).toBe(403)
      expect(answer.said).toContain('whose credentials and mode')
      expect(await access(BOT)).toEqual({ monitors: [], fullAccess: false })
    })

    test('of a Bot, while its face is taken away, keeps its credentials and mode', async () => {
      await store(TARGET, { credentialAccess: ONE })
      await fullAccess(TARGET)

      for (let round = 0; round < ROUNDS; round += 1) {
        await agentConversations().deleteOne({ sessionId: BOT })
        await store(BOT, { avatar: 'bot-1' })
        await Promise.all([
          move(BOT, TARGET),
          Bun.sleep(round % 40).then(() => face('agent', BOT, false)),
        ])
        expect(await access(BOT)).toEqual({ monitors: [], fullAccess: false })
      }
    }, 60_000)

    test('two at once, each under the other, keep both under what is above them', async () => {
      const back = move === overTool ? toolOf('thread') : move

      await store(BOT, { avatar: 'bot-1' })
      await store(THREAD, { credentialAccess: ONE })
      await fullAccess(THREAD)

      for (let round = 0; round < ROUNDS; round += 1) {
        await agentConversations().updateMany(
          { sessionId: { $in: [CALLER, THREAD] } },
          { $set: { parentSessionId: BOT } },
        )
        const answers = await Promise.all([move(CALLER, THREAD), back(THREAD, CALLER)])

        expect(answers.filter(({ ok }) => ok)).toHaveLength(1)
        expect(await access(CALLER)).toEqual({ monitors: [], fullAccess: false })
        expect(await access(THREAD)).toEqual({ monitors: [], fullAccess: false })
      }
    }, 60_000)
  })

  test('by set_thread_parent, under the conversation that calls it, is done', async () => {
    await store(THREAD, { credentialAccess: ONE })
    await expectMoved(overTool, THREAD, CALLER)
    expect(await access(THREAD)).toEqual(await access(CALLER))
  })

  test('by an agent token with DELETE follows the same rule', async () => {
    await store(BOT, { avatar: 'bot-1' })
    await store(THREAD, { parentSessionId: BOT, credentialAccess: ONE })
    await expectKept(overRest('agent', 'DELETE'), THREAD, null)
  })

  test('by an agent token, the face of a Bot that is not nested can go', async () => {
    await store(BOT, { avatar: 'bot-1', credentialAccess: ONE })
    expect((await face('agent', BOT, false)).status).toBe(200)
    expect((await access(BOT)).monitors).toEqual(['kuma-a'])
  })

  test('by the person, and so is taking the face of a nested Bot away', async () => {
    await store(TARGET, { credentialAccess: ONE })
    await store(BOT, { avatar: 'bot-1' })
    await expectMoved(overRest('person'), BOT, TARGET)
    expect((await face('person', BOT, false)).status).toBe(200)
    expect((await access(BOT)).monitors).toEqual(['kuma-a'])
  })

  test('only one that is not nested becomes a Bot', async () => {
    await store(THREAD, { parentSessionId: CALLER })
    expect(await claimBotAvatar(THREAD, 'bot-1', userId)).toBe(false)
    expect((await face('agent', THREAD, true)).status).toBe(400)
  })

  test('by the person is done, and the conversation takes on what is above it', async () => {
    await store(BOT, { avatar: 'bot-1', credentialAccess: ONE })
    await fullAccess(BOT)
    await store(THREAD)
    await expectMoved(overRest('person'), THREAD, BOT)
    expect(await access(THREAD)).toEqual({ monitors: ['kuma-a'], fullAccess: true })
    await expectMoved(overRest('person'), THREAD, null)
    await expectMoved(overRest('person'), THREAD, BOT)
    await expectMoved(overRest('person', 'DELETE'), THREAD, null)
    expect(await access(THREAD)).toEqual({ monitors: [], fullAccess: false })
  })

  test.each([['the person', overRest('person')] as [string, Move], ...agents])(
    'by %s is refused in a loop and outside the owner and team',
    async (_who, move) => {
      await store(THREAD, { parentSessionId: CALLER })
      await store(OTHER_OWNER, { userId: new ObjectId().toHexString() })
      await store(OTHER_TEAM, { teamId: new ObjectId().toHexString() })

      for (const parent of [CALLER, THREAD, OTHER_OWNER, OTHER_TEAM, randomUUID()]) {
        expect(await move(CALLER, parent)).toMatchObject({ ok: false })
        expect(await parentOf(CALLER)).toBeNull()
      }

      for (const mine of [OTHER_OWNER, OTHER_TEAM]) {
        expect(await move(mine, CALLER)).toMatchObject({ ok: false })
        expect(await parentOf(mine)).toBeNull()
      }
    },
  )
})
