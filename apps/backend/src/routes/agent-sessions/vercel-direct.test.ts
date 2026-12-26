import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useModels } from '@/lib/test/doubles/models'

import type { AgentVars } from '@/routes/agent-sessions/shared'

// The session route against a local stand-in for the Vercel API.
const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const MEMBER = new ObjectId().toHexString()
const BINDING = new ObjectId()
let writeEnabled: boolean | undefined
let selected: string[] | undefined
let allowList: string[] | undefined
let currentTeam = TEAM
let legacy = false
let tokenName: string
let rejectAuth: string | null
let rest: { status: number; body: unknown }
let seen: { method: string; url: string; auth: string | null; body: string }[]
let server: ReturnType<typeof Bun.serve>
const vercel = config.byos.vercel as {
  clientId?: string
  clientSecret?: string
  apiBaseUrl: string
}
const saved = { ...vercel }

useModels({
  teamByosBindings: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      !filter._id.equals(TEAM)
        ? null
        : {
            _id: TEAM,
            vercelIntegrations: [
              {
                id: BINDING,
                label: 'Direct account',
                handle: 'direct',
                email: null,
                authorizedBy: MEMBER,
                ...(legacy ? {} : { installationId: 'icfg_direct' }),
                ...(writeEnabled === undefined ? {} : { writeEnabled }),
                createdAt: new Date(),
                access: { memberAllowList: allowList, updatedAt: new Date(), updatedBy: MEMBER },
              },
            ],
          },
  }),
})
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ vercelIntegrationIds: selected }),
})
const { vercelScoped } = await import('./vercel')

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = await request.text()

      if (url.pathname === '/v2/oauth/access_token') {
        return Response.json({
          access_token: tokenName,
          expires_in: 3600,
          team_id: 'team_direct',
        })
      }
      seen.push({
        method: request.method,
        url: url.pathname + url.search,
        auth: request.headers.get('authorization'),
        body,
      })

      if (
        rejectAuth &&
        (rejectAuth === '*' || request.headers.get('authorization') === `Bearer ${rejectAuth}`)
      ) {
        // The literal body Vercel returned for an expired token in #7464.
        return Response.json({ error: { code: 'forbidden', invalidToken: true } }, { status: 403 })
      }

      return Response.json(rest.body, { status: rest.status })
    },
  })
  Object.assign(vercel, {
    apiBaseUrl: `http://127.0.0.1:${server.port}`,
    clientId: 'oac_test',
    clientSecret: 'secret_test',
  })
})
afterAll(() => {
  void server.stop(true)
  Object.assign(vercel, saved)
})
beforeEach(() => {
  writeEnabled = false
  selected = [BINDING.toHexString()]
  allowList = [MEMBER]
  currentTeam = TEAM
  legacy = false
  tokenName = 'tok_direct'
  rejectAuth = null
  rest = { status: 200, body: { ok: true } }
  seen = []
})

function execute(body: unknown) {
  const app = new Hono<{ Variables: AgentVars }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, currentTeam.toHexString() as never)
    c.set('userId', MEMBER)
    c.set('agent', { userId: MEMBER, sessionId: 'fixture-session' } as AgentVars['agent'])
    await next()
  })
  app.route('/vercel-integrations/:integrationId', vercelScoped.mount())

  return app.request(`/vercel-integrations/${BINDING.toHexString()}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const read = { tool: 'VERCEL_GET_DEPLOYMENT', arguments: { idOrUrl: 'dpl_1' } }

describe('session-scoped access', () => {
  test.each([[[]], [undefined]])('denies missing and empty selection (%j)', async (value) => {
    selected = value
    expect((await execute(read)).status).toBe(403)
    expect(seen).toHaveLength(0)
  })
  test('denies member access removed after selection, or a missing allow-list', async () => {
    allowList = []
    expect((await execute(read)).status).toBe(403)
    allowList = undefined
    expect((await execute(read)).status).toBe(403)
    expect(seen).toHaveLength(0)
  })
  test('does not look up a binding in another team', async () => {
    currentTeam = OTHER_TEAM
    expect((await execute(read)).status).toBe(404)
    expect(seen).toHaveLength(0)
  })
  test('refuses a caller-chosen installation or a URL in place of an id', async () => {
    expect((await execute({ ...read, installationId: 'icfg_other' })).status).toBe(400)
    const url = await execute({
      tool: 'VERCEL_GET_DEPLOYMENT',
      arguments: { idOrUrl: 'https://evil.example/v1/env' },
    })

    expect(url.status).toBe(400)
    expect(await url.text()).toContain('vercel_arguments_not_allowed')
    expect(seen).toHaveLength(0)
  })
  test.each([
    'VERCEL_GET_PROJECT_ENV',
    'VERCEL_LIST_ENV_VARIABLES',
    'VERCEL_CREATE_AUTH_TOKEN',
    'VERCEL_EXECUTE_SANDBOX_COMMAND',
    'VERCEL_INVITE_USER_TO_TEAM',
    'VERCEL_DELETE_PROJECT',
    'VERCEL_DELETE_CONFIGURATION',
  ])('refuses unapproved tool %s with 400 before any Vercel request', async (tool) => {
    const response = await execute({ tool, arguments: {} })

    expect(response.status).toBe(400)
    expect(await response.text()).toContain('vercel_tool_not_allowed')
    expect(seen).toHaveLength(0)
  })
  test('a binding saved before direct calls must reconnect', async () => {
    legacy = true
    const response = await execute(read)

    expect(response.status).toBe(403)
    expect(await response.text()).toContain('vercel_reconnect_required')
    expect(seen).toHaveLength(0)
  })
})

describe('direct Vercel execution', () => {
  test('calls Vercel with the renewed token and the installation team', async () => {
    const response = await execute(read)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ successful: true, data: { ok: true } })
    expect(seen).toEqual([
      {
        method: 'GET',
        url: '/v13/deployments/dpl_1?teamId=team_direct',
        auth: 'Bearer tok_direct',
        body: '',
      },
    ])
  })

  test('keeps the read-only default for write tools', async () => {
    const response = await execute({ tool: 'VERCEL_CANCEL_DEPLOYMENT', arguments: { id: 'dpl_1' } })

    expect(response.status).toBe(403)
    expect(seen).toHaveLength(0)
  })

  test('runs a write tool once write is enabled', async () => {
    writeEnabled = true
    await execute({ tool: 'VERCEL_CANCEL_DEPLOYMENT', arguments: { id: 'dpl_1' } })

    expect(seen[0]).toMatchObject({
      method: 'PATCH',
      url: '/v12/deployments/dpl_1/cancel?teamId=team_direct',
    })
  })

  test('maps Vercel errors without echoing their text', async () => {
    rest = { status: 401, body: { error: { code: 'forbidden', message: 'secret-looking text' } } }
    const revoked = await execute(read)

    expect(revoked.status).toBe(403)
    expect(await revoked.text()).toContain('vercel_reconnect_required')
    rest = {
      status: 403,
      body: { error: { code: 'missing_scope', message: 'secret-looking text' } },
    }
    const denied = await (await execute(read)).text()

    expect(denied).toContain('vercel_permission_denied')
    expect(denied).not.toContain('secret-looking')
    rest = { status: 404, body: { error: { code: 'not_found', message: 'x' } } }

    expect((await execute(read)).status).toBe(503)
  })

  test('renews and retries once when Vercel rejects the token with 403 invalidToken (#7464)', async () => {
    await execute(read)
    seen = []
    tokenName = 'tok_renewed'
    rejectAuth = 'tok_direct'
    const response = await execute(read)

    expect(response.status).toBe(200)
    expect(seen.map((call) => call.auth)).toEqual(['Bearer tok_direct', 'Bearer tok_renewed'])
  })

  test('asks to reconnect when a renewed token is rejected too', async () => {
    tokenName = 'tok_again'
    rejectAuth = '*'
    const response = await execute(read)

    expect(response.status).toBe(403)
    expect(await response.text()).toContain('vercel_reconnect_required')
    expect(seen).toHaveLength(2)
  })
})
