import { readdirSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

/**
 * An agent token or an agent run acts as its person but may not share what the
 * person owns (a conversation, a Bot, use of a computer) or link a chat account
 * to them. These go through the real app and auth middleware, so a route that
 * moves or a rule that stops matching fails here.
 */
const USER = '64b5f1c2e4b0a1d2c3e4f5ab'
const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const user = { id: USER, email: 'ada@example.com', name: 'Ada' }

const signedIn: Record<string, Record<string, unknown>> = {
  agent: { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } },
  run: { agentRun: true },
  personal: { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } },
}

useDb({
  db: (() => ({
    collection: () => ({ findOne: () => Promise.resolve(null) }),
  })) as unknown as typeof dbActual.db,
})
useIdentity({
  authenticateToken: (token: string) =>
    Promise.resolve(token in signedIn ? { user, ...signedIn[token] } : null),
  getTeamMembership: () => Promise.resolve(null),
})

for (const file of readdirSync(new URL('../lib/test/doubles', import.meta.url))) {
  await import(`@/lib/test/doubles/${file}`)
}

const { app } = await import('@/index-app')

const routeKeys = new Set(app.routes.map((r) => `${r.method} ${r.path}`))

/** [route as the app declares it, a path it matches] */
const sharing: [string, string][] = [
  ['POST /agent/conversations/:sessionId/participants', '/agent/conversations/s1/participants'],
  ['PATCH /agent/conversations/:sessionId/access', '/agent/conversations/s1/access'],
  ['PATCH /agent/conversations/:sessionId/visibility', '/agent/conversations/s1/visibility'],
  ['POST /agent/conversations/:sessionId/agents', '/agent/conversations/s1/agents'],
  ['POST /slack/mappings/:workspaceId/:channelId/bots', '/slack/mappings/T1/C1/bots'],
  [
    'POST /teams/:teamId/slack/mappings/:workspaceId/:channelId/bots',
    `/teams/${TEAM}/slack/mappings/T1/C1/bots`,
  ],
  ['POST /teams/:teamId/telegram/chats/:chatId/bots', `/teams/${TEAM}/telegram/chats/1/bots`],
]
const linking: [string, string][] = [
  ['PUT /slack/user-mappings/self', '/slack/user-mappings/self'],
  ['PUT /slack/user-mappings', '/slack/user-mappings'],
  ['DELETE /slack/user-mappings/:workspaceId/:slackUserId', '/slack/user-mappings/T1/U1'],
  ['POST /lark/pair-code', '/lark/pair-code'],
  ['DELETE /lark/user-mappings/:openId', '/lark/user-mappings/ou1'],
  [
    'POST /teams/:teamId/discord-installations/start-link',
    `/teams/${TEAM}/discord-installations/start-link`,
  ],
  [
    'POST /teams/:teamId/discord-installations/start-oauth',
    `/teams/${TEAM}/discord-installations/start-oauth`,
  ],
  [
    'POST /teams/:teamId/slack-installations/start-oauth',
    `/teams/${TEAM}/slack-installations/start-oauth`,
  ],
]
/** Reading, removing someone and leaving stay open to them. */
const open: [string, string][] = [
  ['GET /agent/conversations/:sessionId/participants', '/agent/conversations/s1/participants'],
  [
    'DELETE /agent/conversations/:sessionId/participants/:userId',
    `/agent/conversations/s1/participants/${USER}`,
  ],
  ['GET /agent/conversations/:sessionId/agents', '/agent/conversations/s1/agents'],
  ['GET /slack/user-mappings/me', '/slack/user-mappings/me'],
  ['GET /lark/user-mappings', '/lark/user-mappings'],
]

const call = async (key: string, path: string, token: string, body: unknown = {}) => {
  const method = key.split(' ')[0]
  const res = await app.request(`${path}?teamId=${TEAM}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify({ teamId: TEAM, ...(body as object) }) }),
  })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } }

  return { status: res.status, code: json.error?.code }
}

describe('agent tokens and runs cannot share or link for their person', () => {
  test('every route listed here is one the app serves', () => {
    const missing = [...sharing, ...linking, ...open].filter(([key]) => !routeKeys.has(key))

    expect(missing).toEqual([])
  })

  for (const token of ['agent', 'run']) {
    test.each([...sharing, ...linking])(`${token}: %s is refused`, async (key, path) => {
      expect(await call(key, path, token)).toEqual({ status: 403, code: 'cli_token_forbidden' })
    })

    test.each(open)(`${token}: %s stays open`, async (key, path) => {
      expect((await call(key, path, token)).code).not.toBe('cli_token_forbidden')
    })
  }

  test.each([...sharing, ...linking])('a personal token still reaches %s', async (key, path) => {
    expect((await call(key, path, 'personal')).code).not.toBe('cli_token_forbidden')
  })
})

describe('moving a conversation', () => {
  const move = 'POST /agent/conversations/:sessionId/runtime'
  const path = '/agent/conversations/s1/runtime'

  test.each(['agent', 'run'])(
    '%s cannot give teammates use of the target computer',
    async (token) => {
      expect(await call(move, path, token, { runtimeId: 'r1', grantComputerUse: true })).toEqual({
        status: 403,
        code: 'cli_token_forbidden',
      })
    },
  )

  test.each(['agent', 'run'])('%s can still move without it', async (token) => {
    expect((await call(move, path, token, { runtimeId: 'r1' })).code).not.toBe(
      'cli_token_forbidden',
    )
  })

  test('a personal token can still ask for it', async () => {
    expect(
      (await call(move, path, 'personal', { runtimeId: 'r1', grantComputerUse: true })).code,
    ).not.toBe('cli_token_forbidden')
  })
})
