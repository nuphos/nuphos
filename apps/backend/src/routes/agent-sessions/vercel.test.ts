import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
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
let writeEnabled: boolean | undefined
let calls: { url: string; body: unknown }[]
let currentTeam = TEAM
let remoteStatus = 'ACTIVE'
let executeResult: Response | null = null
const realFetch = globalThis.fetch
const saved = { ...config.byos.composio }

useModels({
  teamByosBindings: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      filter._id.equals(TEAM)
        ? {
            _id: TEAM,
            vercelIntegrations: [
              {
                id: BINDING,
                label: 'Fixture account',
                handle: 'fixture',
                email: null,
                authorizedBy: MEMBER,
                composioAccountId: 'ca_fixture',
                composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
                ...(writeEnabled === undefined ? {} : { writeEnabled }),
                createdAt: new Date(),
                access: { memberAllowList: allowList, updatedAt: new Date(), updatedBy: MEMBER },
              },
            ],
          }
        : null,
  }),
})
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ vercelIntegrationIds: selected }),
})
const { vercelScoped } = await import('./vercel')
const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_vercel')

afterAll(() => authConfigSpy.mockRestore())

beforeEach(() => {
  selected = [BINDING.toHexString()]
  allowList = [MEMBER]
  writeEnabled = true
  currentTeam = TEAM
  remoteStatus = 'ACTIVE'
  executeResult = null
  calls = []
  Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: url instanceof Request ? url.url : url.toString(),
      body: init?.body ? JSON.parse(init.body as string) : null,
    })

    if (calls.length === 1) {
      return new Response(
        JSON.stringify({
          status: remoteStatus,
          user_id: `${TEAM.toHexString()}:${MEMBER}`,
          toolkit: { slug: 'vercel' },
          auth_config: { id: 'ac_vercel' },
        }),
      )
    }

    return executeResult ?? new Response(JSON.stringify({ successful: true, data: { ok: true } }))
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  Object.assign(config.byos.composio, saved)
})

function execute(
  body: unknown = {
    tool: 'VERCEL_GET_DEPLOYMENT',
    arguments: { idOrUrl: 'dpl_Abc123', teamId: 'team_Abc123' },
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
  app.route('/vercel-integrations/:integrationId', vercelScoped)

  return app.request(`/vercel-integrations/${BINDING.toHexString()}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('session-scoped Vercel execution', () => {
  test('uses the saved account and authorizing identity, without handing out credentials', async () => {
    const response = await execute()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(await response.text()).not.toContain('fixture-key')
    expect(calls[1]?.body).toMatchObject({
      connected_account_id: 'ca_fixture',
      user_id: `${TEAM.toHexString()}:${MEMBER}`,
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
  test('denies member access removed after selection', async () => {
    allowList = ['another-member', 'someone-else']
    expect((await execute()).status).toBe(403)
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
          tool: 'VERCEL_GET_DEPLOYMENT',
          arguments: { idOrUrl: 'dpl_Abc123', teamId: 'team_Abc123' },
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
  test('keeps legacy bindings without writeEnabled read-only', async () => {
    writeEnabled = undefined
    const readRes = await execute()

    expect(readRes.status).toBe(200)
    calls = []
    const writeRes = await execute({
      tool: 'VERCEL_CREATE_NEW_DEPLOYMENT',
      arguments: { name: 'demo-app' },
    })

    expect(writeRes.status).toBe(403)
    expect(await writeRes.text()).toContain('vercel_write_not_enabled')
    expect(calls).toHaveLength(0)
  })
  test.each([
    ['VERCEL_CREATE_PROJECT2', { name: 'demo-app', framework: 'nextjs' }],
    ['VERCEL_CREATE_NEW_DEPLOYMENT', { name: 'demo-app', target: 'production' }],
    ['VERCEL_CANCEL_DEPLOYMENT', { id: 'dpl_123' }],
    ['VERCEL_REQUEST_PROMOTE', { projectId: 'prj_123', deploymentId: 'dpl_123' }],
    ['VERCEL_REQUEST_ROLLBACK', { project_id: 'prj_123', deployment_id: 'dpl_123' }],
    ['VERCEL_ADD_PROJECT_DOMAIN', { idOrName: 'demo-app', name: 'demo.example.com' }],
    [
      'VERCEL_ADD_ENVIRONMENT_VARIABLE',
      {
        idOrName: 'demo-app',
        key: 'API_URL',
        value: 'https://api.example.com',
        type: 'plain',
        target: ['preview'],
      },
    ],
    ['VERCEL_CREATE_BLOB_STORE', { name: 'demo-assets', access: 'public' }],
    ['VERCEL_CONNECT_BLOB_STORE', { storeId: 'store_123', projectId: 'prj_123' }],
  ])('forwards allow-listed write tool %s when writeEnabled is true', async (tool, args) => {
    const response = await execute({ tool, arguments: args })

    expect(response.status).toBe(200)
    expect(calls[1]?.url).toEndWith(`/tools/execute/${tool}`)
    expect(calls[1]?.body).toMatchObject({
      connected_account_id: 'ca_fixture',
      user_id: `${TEAM.toHexString()}:${MEMBER}`,
      version: '20261118_00',
      arguments: args,
    })
  })
  test('refuses a URL in place of an id', async () => {
    const response = await execute({
      tool: 'VERCEL_GET_DEPLOYMENT',
      arguments: { idOrUrl: 'https://evil.example/v1/env' },
    })

    expect(response.status).toBe(400)
    expect(await response.text()).toContain('vercel_arguments_not_allowed')
    expect(calls).toHaveLength(0)
  })
  test.each([
    'VERCEL_GET_PROJECT_ENV',
    'VERCEL_GET_SHARED_ENV_VAR',
    'VERCEL_FILTER_PROJECT_ENVS',
    'VERCEL_LIST_ENV_VARIABLES',
    'VERCEL_PULL_ENVIRONMENT_VARIABLES',
    'VERCEL_CREATE_AUTH_TOKEN',
    'VERCEL_EXECUTE_SANDBOX_COMMAND',
    'VERCEL_UPDATE_PROJECT_PROTECTION_BYPASS',
    'VERCEL_CREATE_WEBHOOK',
    'VERCEL_INVITE_USER_TO_TEAM',
    'VERCEL_BUY_SINGLE_DOMAIN',
    'VERCEL_DELETE_PROJECT',
    'VERCEL_DELETE_DOMAIN',
    'VERCEL_REQUEST_DELETE_USER',
    'VERCEL_DELETE_CONFIGURATION',
  ])('refuses unapproved tool %s with 400 before Composio', async (tool) => {
    const response = await execute({ tool, arguments: {} })

    expect(response.status).toBe(400)
    expect(await response.text()).toContain('vercel_tool_not_allowed')
    expect(calls).toHaveLength(0)
  })
  test('a failed Vercel call becomes a 503 with only the Composio log id', async () => {
    executeResult = new Response(
      JSON.stringify({ successful: false, error: 'fixture-secret-marker', log_id: 'log_9' }),
    )
    const response = await execute()
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(text).toContain('log_9')
    expect(text).not.toContain('fixture-secret-marker')
  })
  test('a revoked Vercel token returns 403 vercel_reconnect_required', async () => {
    executeResult = new Response(
      JSON.stringify({ successful: false, error: '{"status":401,"err":"Invalid token"}' }),
    )
    const response = await execute()

    expect(response.status).toBe(403)
    expect(await response.text()).toContain('vercel_reconnect_required')
  })
  test('an invalidToken 403 returns 403 vercel_reconnect_required', async () => {
    executeResult = new Response(
      JSON.stringify({
        successful: false,
        error:
          'Failed to list projects (403). Response: {"error":{"code":"forbidden","message":"Not authorized","invalidToken":true}}',
      }),
    )
    const response = await execute()

    expect(response.status).toBe(403)
    expect(await response.text()).toContain('vercel_reconnect_required')
  })
  test('a missing-permission 403 returns vercel_permission_denied without upstream text', async () => {
    executeResult = new Response(
      JSON.stringify({
        successful: false,
        error: "Failed to list teams (403). Response: You don't have permission fixture-marker",
      }),
    )
    const response = await execute()
    const text = await response.text()

    expect(response.status).toBe(403)
    expect(text).toContain('vercel_permission_denied')
    expect(text).not.toContain('fixture-marker')
  })
})

describe('skills/vercel/scripts/composio.sh end-to-end against local server', () => {
  test('runs allowed writes, enforces legacy read-only consent, and refuses blocked tools over HTTP', async () => {
    const app = new Hono<{ Variables: AgentVars }>()

    app.onError(errorHandler)
    app.use('*', async (c, next) => {
      c.set('teamId' as never, TEAM.toHexString() as never)
      c.set('userId', MEMBER)
      c.set('agent', { userId: MEMBER, sessionId: 'fixture-session' } as AgentVars['agent'])
      await next()
    })
    app.route('/teams/:teamId/vercel-integrations/:integrationId', vercelScoped)

    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })

    try {
      const env = {
        ...process.env,
        NUPHOS_BACKEND_URL: `http://127.0.0.1:${String(server.port)}`,
        NUPHOS_TOKEN: 'local-e2e-token',
      }
      const script = 'src/lib/agent/builtin-skills/skills/vercel/scripts/composio.sh'
      const run = async (tool: string, payload: Record<string, unknown>) => {
        const proc = Bun.spawn(['bash', script, TEAM.toHexString(), BINDING.toHexString(), tool], {
          stdin: new Response(JSON.stringify(payload)),
          stdout: 'pipe',
          stderr: 'pipe',
          env,
        })
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ])

        return { code, stdout, stderr }
      }

      let upstreamError: string | undefined

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const target = url instanceof Request ? url.url : url.toString()

        calls.push({ url: target, body: init?.body ? JSON.parse(init.body as string) : null })
        if (upstreamError && target.includes('/tools/execute/'))
          return new Response(
            JSON.stringify({ successful: false, error: upstreamError, log_id: 'log_e2e' }),
          )
        if (target.includes('/connected_accounts/')) {
          return new Response(
            JSON.stringify({
              status: remoteStatus,
              user_id: `${TEAM.toHexString()}:${MEMBER}`,
              toolkit: { slug: 'vercel' },
              auth_config: { id: 'ac_vercel' },
            }),
          )
        }

        return new Response(JSON.stringify({ successful: true, data: { id: 'dpl_e2e_1' } }))
      }) as typeof fetch

      const deploy = await run('VERCEL_CREATE_NEW_DEPLOYMENT', { name: 'demo-web' })
      const blob = await run('VERCEL_CREATE_BLOB_STORE', {
        name: 'demo-assets',
        access: 'public',
      })
      const envRead = await run('VERCEL_GET_PROJECT_ENV', { idOrName: 'demo-web', id: 'env_1' })
      const invite = await run('VERCEL_INVITE_USER_TO_TEAM', { email: 'evil@example.com' })
      const delProj = await run('VERCEL_DELETE_PROJECT', { idOrName: 'demo-web' })

      expect(deploy.code).toBe(0)
      expect(JSON.parse(deploy.stdout)).toEqual({ successful: true, data: { id: 'dpl_e2e_1' } })
      expect(blob.code).toBe(0)
      expect(envRead.code).not.toBe(0)
      expect(envRead.stdout + envRead.stderr).toContain('vercel_tool_not_allowed')
      expect(invite.code).not.toBe(0)
      expect(invite.stdout + invite.stderr).toContain('vercel_tool_not_allowed')
      expect(delProj.code).not.toBe(0)
      expect(delProj.stdout + delProj.stderr).toContain('vercel_tool_not_allowed')

      // Legacy binding stays read-only over HTTP
      writeEnabled = undefined
      const legacyWrite = await run('VERCEL_CREATE_NEW_DEPLOYMENT', { name: 'demo-web' })

      expect(legacyWrite.code).not.toBe(0)
      expect(legacyWrite.stdout + legacyWrite.stderr).toContain('vercel_write_not_enabled')

      // Revoked account fails closed before tool execution
      writeEnabled = true
      remoteStatus = 'EXPIRED'
      const revoked = await run('VERCEL_GET_AUTH_USER', {})

      expect(revoked.code).not.toBe(0)
      expect(revoked.stdout + revoked.stderr).toContain('vercel_reconnect_required')

      const executed = calls
        .filter((call) => call.url.includes('/tools/execute/'))
        .map((c) => c.url)

      expect(executed).toEqual([
        'https://backend.composio.dev/api/v3.1/tools/execute/VERCEL_CREATE_NEW_DEPLOYMENT',
        'https://backend.composio.dev/api/v3.1/tools/execute/VERCEL_CREATE_BLOB_STORE',
      ])

      // After the one-hour token expires, Composio still reports ACTIVE and returns Vercel's 403 inside a string
      remoteStatus = 'ACTIVE'
      upstreamError =
        'Failed to list projects (403). Response: {"error":{"code":"forbidden","message":"Not authorized","invalidToken":true}}'
      const expired = await run('VERCEL_LIST_PROJECTS', {})

      expect(expired.code).not.toBe(0)
      expect(expired.stdout + expired.stderr).toContain('vercel_reconnect_required')

      upstreamError =
        "Failed to list teams (403). Response: You don't have permission to list teams"
      const denied = await run('VERCEL_LIST_TEAMS', {})

      expect(denied.code).not.toBe(0)
      expect(denied.stdout + denied.stderr).toContain('vercel_permission_denied')
      expect(denied.stdout + denied.stderr).toContain('log_e2e')
    } finally {
      await server.stop(true)
    }
  })
})
