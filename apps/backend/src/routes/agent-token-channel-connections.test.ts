import { readdirSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

/**
 * An agent token or an agent run acts as its person but may not connect a Slack
 * or Lark channel to the team or take one out, turn a Discord channel on or
 * off, connect the team's Lark app or remove its Slack, Lark or Discord app,
 * nor connect or remove its person's WhatsApp agent. These go through the real
 * app and auth middleware, so a route that moves or a rule that stops matching
 * fails here.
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

/** [route as the app declares it, method, a path that reaches it] */
const connecting: [string, string, string][] = [
  ['PUT /slack/mappings', 'PUT', '/slack/mappings'],
  ['PUT /slack/mappings', 'PUT', `/teams/${TEAM}/slack/mappings`],
  [
    'DELETE /slack/mappings/:workspaceId/:channelId',
    'DELETE',
    `/slack/mappings/T0123/C0456?teamId=${TEAM}`,
  ],
  [
    'DELETE /slack/mappings/:workspaceId/:channelId',
    'DELETE',
    `/teams/${TEAM}/slack/mappings/T0123/C0456`,
  ],
  ['PUT /lark/mappings', 'PUT', '/lark/mappings'],
  ['DELETE /lark/mappings/:chatId', 'DELETE', `/lark/mappings/oc_0123?teamId=${TEAM}`],
  ['PUT /teams/:teamId/lark-installations', 'PUT', `/teams/${TEAM}/lark-installations`],
  ['DELETE /teams/:teamId/lark-installations', 'DELETE', `/teams/${TEAM}/lark-installations`],
  ['DELETE /teams/:teamId/slack-installations', 'DELETE', `/teams/${TEAM}/slack-installations`],
  ['DELETE /teams/:teamId/discord-installations', 'DELETE', `/teams/${TEAM}/discord-installations`],
  [
    'PUT /teams/:teamId/discord-installations/channels/:channelId',
    'PUT',
    `/teams/${TEAM}/discord-installations/channels/1`,
  ],
  [
    'DELETE /teams/:teamId/discord-installations/channels/:channelId',
    'DELETE',
    `/teams/${TEAM}/discord-installations/channels/1`,
  ],
  ['PUT /whatsapp', 'PUT', '/whatsapp'],
  ['DELETE /whatsapp', 'DELETE', `/whatsapp?teamId=${TEAM}`],
]
/** Reading stays open to them, and so does taking their own Bot out of a channel. */
const open: [string, string, string][] = [
  ['GET /slack/mappings', 'GET', `/slack/mappings?teamId=${TEAM}`],
  ['GET /slack/mappings', 'GET', `/teams/${TEAM}/slack/mappings`],
  [
    'DELETE /slack/mappings/:workspaceId/:channelId/bots/:botSessionId',
    'DELETE',
    `/slack/mappings/T0123/C0456/bots/b-1?teamId=${TEAM}`,
  ],
  ['GET /lark/mappings', 'GET', `/lark/mappings?teamId=${TEAM}`],
  ['GET /teams/:teamId/lark-installations', 'GET', `/teams/${TEAM}/lark-installations`],
  ['GET /teams/:teamId/slack-installations', 'GET', `/teams/${TEAM}/slack-installations`],
  ['GET /teams/:teamId/discord-installations', 'GET', `/teams/${TEAM}/discord-installations`],
  ['GET /whatsapp', 'GET', `/whatsapp?teamId=${TEAM}`],
]

const call = async (method: string, path: string, token: string) => {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify({ teamId: TEAM }) }),
  })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } }

  return { status: res.status, code: json.error?.code }
}

const refused = { status: 403, code: 'cli_token_forbidden' }

describe('agent tokens and runs leave channel and WhatsApp connections to people', () => {
  test.each([...connecting, ...open])('the app serves %s', (key) => {
    expect(routeKeys.has(key)).toBe(true)
  })

  for (const token of ['agent', 'run']) {
    test.each(connecting)(`${token}: %s via %s %s is refused`, async (_key, method, path) => {
      expect(await call(method, path, token)).toEqual(refused)
    })

    test.each(open)(`${token}: %s via %s %s stays open`, async (_key, method, path) => {
      expect((await call(method, path, token)).code).not.toBe('cli_token_forbidden')
    })
  }

  test.each(connecting)(
    'a personal token still reaches %s via %s %s',
    async (_key, method, path) => {
      expect((await call(method, path, 'personal')).code).not.toBe('cli_token_forbidden')
    },
  )
})
