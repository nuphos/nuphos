import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { clearCanvaSessions, forgetCanvaSession } from '@/lib/byos/canva'
import * as composioClient from '@/lib/composio'
import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useModels } from '@/lib/test/doubles/models'

import type { AgentVars } from '@/routes/agent-sessions/shared'

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const MEMBER = new ObjectId().toHexString()
const BINDING = new ObjectId()
let selected: string[] | undefined
let allowList: string[] | undefined
let calls: { url: string; body: unknown }[]
let currentTeam = TEAM
let remoteStatus = 'ACTIVE'
let executeResults: Response[] = []
const realFetch = globalThis.fetch
const saved = { ...config.byos.composio }

useModels({
  teamByosBindings: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      filter._id.equals(TEAM)
        ? {
            _id: TEAM,
            canvaIntegrations: [
              {
                id: BINDING,
                label: 'Fixture account',
                handle: 'fixture',
                email: null,
                authorizedBy: MEMBER,
                composioAccountId: 'ca_fixture',
                composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
                createdAt: new Date(),
                access: { memberAllowList: allowList, updatedAt: new Date(), updatedBy: MEMBER },
              },
            ],
          }
        : null,
  }),
})
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ canvaIntegrationIds: selected }),
})
const { canvaScoped } = await import('./canva')
const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_canva')

afterAll(() => authConfigSpy.mockRestore())

beforeEach(() => {
  selected = [BINDING.toHexString()]
  allowList = [MEMBER]
  currentTeam = TEAM
  remoteStatus = 'ACTIVE'
  executeResults = []
  calls = []
  clearCanvaSessions()
  Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = url instanceof Request ? url.url : url.toString()

    calls.push({ url: target, body: init?.body ? JSON.parse(init.body as string) : null })
    if (target.endsWith('/tool_router/session'))
      return new Response(JSON.stringify({ session_id: `trs_${calls.length}` }))
    if (target.endsWith('/execute'))
      return (
        executeResults.shift() ??
        new Response(JSON.stringify({ result_type: 'completed', data: { name: 'Fixture file' } }))
      )

    return new Response(
      JSON.stringify({
        status: remoteStatus,
        user_id: `${TEAM.toHexString()}:${MEMBER}`,
        toolkit: { slug: 'canva' },
        auth_config: { id: 'ac_canva' },
      }),
    )
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  Object.assign(config.byos.composio, saved)
})

function execute(
  body: unknown = {
    tool: 'CANVA_LIST_USER_DESIGNS',
    arguments: { limit: 5 },
  },
) {
  const app = new Hono<{ Variables: AgentVars }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, currentTeam.toHexString() as never)
    c.set('userId', MEMBER)
    c.set('agent', { userId: MEMBER, sessionId: 'fixture-session' } as AgentVars['agent'])
    await next()
  })
  app.route('/canva-integrations/:integrationId', canvaScoped.mount())

  return app.request(`/canva-integrations/${BINDING.toHexString()}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('session-scoped Canva execution', () => {
  test('uses the saved account and authorizing identity, without handing out credentials', async () => {
    const response = await execute()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(await response.text()).not.toContain('fixture-key')
    expect(calls[1]?.url).toEndWith('/tool_router/session')
    expect(calls[1]?.body).toMatchObject({
      user_id: `${TEAM.toHexString()}:${MEMBER}`,
      toolkits: { enable: ['canva'] },
      connected_accounts: { canva: ['ca_fixture'] },
    })
  })
  test.each([{ value: [] }, { value: undefined }])(
    'denies missing and empty selection before Composio',
    async ({ value }) => {
      selected = value === undefined ? undefined : [...value]
      expect((await execute()).status).toBe(403)
      expect(calls).toHaveLength(0)
    },
  )
  test('hides a binding its owner made private after selection', async () => {
    allowList = ['someone-else']
    expect((await execute()).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
  test('a missing allow-list fails closed', async () => {
    allowList = undefined
    expect((await execute()).status).toBe(403)
    expect(calls).toHaveLength(0)
  })
  test('does not look up a binding in another team', async () => {
    currentTeam = OTHER_TEAM
    expect((await execute()).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
  test('refuses caller-chosen connected account or execution identity', async () => {
    expect(
      (
        await execute({
          tool: 'CANVA_LIST_USER_DESIGNS',
          arguments: {},
          connectedAccountId: 'ca_other',
        })
      ).status,
    ).toBe(400)
    expect(calls).toHaveLength(0)
  })
  test('revoked Composio accounts fail closed without tool execution', async () => {
    remoteStatus = 'EXPIRED'
    expect((await execute()).status).toBe(403)
    expect(calls).toHaveLength(1)
  })
  test.each(['CANVA_CREATE_DESIGN', 'CANVA_CREATE_FOLDER', 'CANVA_UPLOAD_ASSET'])(
    'does not filter %s, so Canva decides by the granted scopes',
    async (tool) => {
      const response = await execute({ tool, arguments: {} })

      expect(response.status).toBe(200)
      expect(calls.at(-1)?.url).toEndWith('/execute')
      expect(calls.at(-1)?.body).toEqual({ tool_slug: tool, arguments: {} })
    },
  )
  test('refuses a tool outside the Canva toolkit', async () => {
    expect((await execute({ tool: 'VERCEL_LIST_PROJECTS', arguments: {} })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  test.each([
    'CANVA_REVOKE_OAUTH_TOKENS',
    'CANVA_EXCHANGE_OAUTH20_ACCESS_OR_REFRESH_TOKEN',
    'CANVA_GET_ACCESS_TOKEN',
    'CANVA_OAUTH_INTROSPECT',
  ])('refuses the grant-level tool %s before any Composio request', async (tool) => {
    const response = await execute({ tool, arguments: {} })

    expect(response.status).toBe(403)
    expect(await response.text()).toContain('canva_tool_not_allowed')
    expect(calls).toEqual([])
  })

  test('reuses the session for the same account', async () => {
    await execute()
    await execute()
    expect(calls.filter((call) => call.url.endsWith('/tool_router/session'))).toHaveLength(1)
    expect(calls.filter((call) => call.url.endsWith('/execute'))).toHaveLength(2)
  })
  test('creates a new session after the account session was forgotten', async () => {
    await execute()
    forgetCanvaSession('ca_fixture')
    await execute()
    expect(calls.filter((call) => call.url.endsWith('/tool_router/session'))).toHaveLength(2)
  })
  test('creates a new session once when Composio no longer has it', async () => {
    await execute()
    executeResults = [new Response(JSON.stringify({ error: { message: 'gone' } }), { status: 404 })]
    const response = await execute()

    expect(response.status).toBe(200)
    expect(calls.filter((call) => call.url.endsWith('/tool_router/session'))).toHaveLength(2)
  })
  test('a call Canva refuses becomes a 503 with only the Composio log id', async () => {
    executeResults = [
      new Response(
        JSON.stringify({ result_type: 'error', error: 'fixture-secret-marker', log_id: 'log_1' }),
      ),
    ]
    const response = await execute()
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(text).toContain('log_1')
    expect(text).not.toContain('fixture-secret-marker')
  })
  test('a revoked Canva grant asks to reconnect', async () => {
    // Shape observed on Composio after the grant was revoked in Canva.
    executeResults = [
      new Response(
        JSON.stringify({
          data: { status_code: 401, message: '{"code":"revoked_access_token"}' },
          error: '{"code":"revoked_access_token","message":"Access token is revoked"}',
          log_id: 'log_1',
          result_type: 'failed',
        }),
      ),
    ]
    const response = await execute()
    const text = await response.text()

    expect(response.status).toBe(403)
    expect(text).toContain('canva_reconnect_required')
  })
})
