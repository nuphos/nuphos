import { resolve } from 'node:path'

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
const REF = 'abcdefghijklmnopqrst'
const SKILL_SCRIPT = resolve(
  import.meta.dir,
  '../../lib/agent/builtin-skills/skills/supabase/scripts/composio.sh',
)

let selected: string[] | undefined
let allowList: string[] | undefined
let writeEnabled: boolean | undefined
let calls: { url: string; body: unknown }[]
let currentTeam = TEAM
let remoteStatus = 'ACTIVE'
let upstreamData: unknown = { name: 'Fixture project' }
let upstreamFailure: object | undefined
const realFetch = globalThis.fetch
const saved = { ...config.byos.composio }

useModels({
  teamByosBindings: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      filter._id.equals(TEAM)
        ? {
            _id: TEAM,
            supabaseIntegrations: [
              {
                id: BINDING,
                label: 'Fixture account',
                handle: 'fixture',
                supabaseOrgId: 'org',
                email: null,
                authorizedBy: MEMBER,
                composioAccountId: 'ca_fixture',
                composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
                ...(writeEnabled !== undefined ? { writeEnabled } : {}),
                createdAt: new Date(),
                access: { memberAllowList: allowList, updatedAt: new Date(), updatedBy: MEMBER },
              },
            ],
          }
        : null,
  }),
})
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ supabaseIntegrationIds: selected }),
})
const { supabaseScoped } = await import('./supabase')
const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_supabase')

afterAll(() => authConfigSpy.mockRestore())

beforeEach(() => {
  selected = [BINDING.toHexString()]
  allowList = [MEMBER]
  writeEnabled = true
  currentTeam = TEAM
  remoteStatus = 'ACTIVE'
  upstreamData = { name: 'Fixture project' }
  upstreamFailure = undefined
  calls = []
  Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: url instanceof Request ? url.url : url.toString(),
      body: init?.body ? JSON.parse(init.body as string) : null,
    })

    return new Response(
      JSON.stringify(
        calls.length === 1
          ? {
              status: remoteStatus,
              user_id: `${TEAM.toHexString()}:${MEMBER}`,
              toolkit: { slug: 'supabase' },
              auth_config: { id: 'ac_supabase' },
            }
          : (upstreamFailure ?? { successful: true, data: upstreamData }),
      ),
    )
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  Object.assign(config.byos.composio, saved)
})

function buildApp() {
  const app = new Hono<{ Variables: AgentVars }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId' as never, currentTeam.toHexString() as never)
    c.set('userId', MEMBER)
    c.set('agent', { userId: MEMBER, sessionId: 'fixture-session' } as AgentVars['agent'])
    await next()
  })
  app.route('/teams/:teamId/supabase-integrations/:integrationId', supabaseScoped.mount())
  app.route('/supabase-integrations/:integrationId', supabaseScoped.mount())

  return app
}

function execute(
  body: unknown = {
    tool: 'SUPABASE_RUN_READ_ONLY_QUERY',
    arguments: { ref: REF, query: 'select 1' },
  },
) {
  return buildApp().request(`/supabase-integrations/${BINDING.toHexString()}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const filler = (prefix: string) => `${prefix}${'a'.repeat(32)}`

describe('session-scoped Supabase execution', () => {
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
          tool: 'SUPABASE_RUN_READ_ONLY_QUERY',
          arguments: { ref: REF, query: 'select 1' },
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
  test('legacy bindings without writeEnabled stay read-only and refuse writes with 403', async () => {
    writeEnabled = undefined
    expect((await execute()).status).toBe(200)
    calls = []
    const writeRes = await execute({
      tool: 'SUPABASE_APPLY_A_MIGRATION',
      arguments: { ref: REF, query: 'create table public.notes(id int)' },
    })

    expect(writeRes.status).toBe(403)
    expect(await writeRes.json()).toMatchObject({
      error: {
        code: 'supabase_write_not_enabled',
        message:
          'This Supabase connection is read-only; reconnect Supabase from the Desktop app to enable write access',
      },
    })
    expect(calls).toHaveLength(0)
  })
  test('forwards curated writes when writeEnabled is true and scrubs Auth response secrets', async () => {
    upstreamData = {
      site_url: 'https://app.example.com',
      smtp_pass: 'must-not-leak',
      external_github_secret: 'must-not-leak',
    }
    const response = await execute({
      tool: 'SUPABASE_UPDATE_PROJECT_AUTH_CONFIG',
      arguments: { ref: REF, site_url: 'https://app.example.com' },
    })

    expect(response.status).toBe(200)
    expect(calls[1]?.url).toEndWith('/tools/execute/SUPABASE_UPDATE_PROJECT_AUTH_CONFIG')
    expect(calls[1]?.body).toMatchObject({
      version: '20261211_00',
      arguments: { ref: REF, site_url: 'https://app.example.com' },
    })
    expect(await response.json()).toEqual({
      successful: true,
      data: { site_url: 'https://app.example.com' },
    })
  })
  test.each([
    'SUPABASE_CREATE_A_PROJECT',
    'SUPABASE_DELETE_PROJECT',
    'SUPABASE_GET_PROJECT_API_KEYS',
    'SUPABASE_GET_PROJECT_SIGNING_KEYS',
    'SUPABASE_LIST_SECRETS',
    'SUPABASE_UPDATE_DATABASE_PASSWORD',
    'SUPABASE_DELETE_STORAGE_BUCKET',
    'SUPABASE_EMPTY_STORAGE_BUCKET',
  ])('refuses %s, which is not on the curated allow-list', async (tool) => {
    expect((await execute({ tool, arguments: {} })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  test('forwards typed arguments to the pinned toolkit version', async () => {
    const response = await execute({
      tool: 'SUPABASE_RUN_READ_ONLY_QUERY',
      arguments: { ref: REF, query: 'select 1' },
    })

    expect(response.status).toBe(200)
    expect(calls[1]?.url).toEndWith('/tools/execute/SUPABASE_RUN_READ_ONLY_QUERY')
    expect(calls[1]?.body).toMatchObject({
      version: '20261211_00',
      arguments: { ref: REF, query: 'select 1' },
    })
  })
  test('refuses a URL in place of an id', async () => {
    const response = await execute({
      tool: 'SUPABASE_GET_PROJECT',
      arguments: { ref: 'https://evil.example/abcdefghijklmnopqrst' },
    })

    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  const failed = (status: number | undefined, error: string) => ({
    successful: false,
    data: status === undefined ? {} : { status_code: status, message: error },
    error,
    log_id: 'log_fixture',
  })

  test.each([400, 403, 404, 422])(
    'passes an upstream %i on a read tool through with the reason',
    async (status) => {
      upstreamFailure = failed(status, 'ERROR: 42883: operator does not exist: text = uuid')
      const response = await execute()

      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({
        error: {
          code: 'supabase_tool_failed',
          message: `Supabase refused this call (HTTP ${String(status)}, Composio log log_fixture): ERROR: 42883: operator does not exist: text = uuid`,
        },
      })
    },
  )
  test('reads the status from a JSON error when the data carries none', async () => {
    upstreamFailure = failed(undefined, '{"status":400,"err":"syntax error"}')
    const response = await execute()

    expect(response.status).toBe(400)
    expect(await response.text()).toContain('syntax error')
  })
  test('keeps credentials, connection strings and URLs out of the reason', async () => {
    const jwt = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJyb2xlIjoic2VydmljZV9yb2xlIn0',
      'c2lnbmF0dXJlc2lnbmF0dXJlc2lnbmF0dXJl',
    ].join('.')

    const fixture = ['fixture', 'pw', '7Hq2'].join('-')

    upstreamFailure = failed(
      400,
      [
        `connect postgresql://postgres:${fixture}@db.abcdefghijklmnopqrst.supabase.co:5432/postgres`,
        `jdbc:postgresql://db.internal.example/postgres?password=${fixture}`,
        `host=db.internal.example user=postgres password=${fixture}`,
        `Authorization: Bearer ${jwt}`,
        `token sbp_${'0123456789abcdef'.repeat(2)}01234567`,
        ['key sb_secret_', 'Ab3dE6gH9jK2mN5pQ8sT1vW4'].join(''),
        '400 Client Error for url: https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/database/query',
      ].join('\n'),
    )
    const response = await execute()
    const text = await response.text()

    expect(response.status).toBe(400)
    for (const secret of [fixture, jwt, 'sbp_0123', 'sb_secret_Ab3', '://'])
      expect(text).not.toContain(secret)
  })
  test.each([
    ['access token', [filler('sbp_')]],
    ['OAuth access token', [filler('sbp_oauth_')]],
    ['secret key', [filler('sb_secret_')]],
    [
      'nested JSON',
      [JSON.stringify({ body: JSON.stringify({ password: 'plain-pw' }) }), 'plain-pw'],
    ],
    [
      'percent-encoded URL',
      ['dsn=postgresql%3A%2F%2Fpostgres%3Aplain-pw%40db.example', 'plain-pw'],
    ],
    ['slash-escaped URL', ['{"dsn":"postgresql:\\/\\/postgres:plain-pw@db.example"}', 'plain-pw']],
    ['scheme-less URL', ['cannot reach postgres:plain-pw@db.example:5432/postgres', 'plain-pw']],
  ])('keeps an unlabelled %s out of the reason', async (_name, [text, secret = text]) => {
    upstreamFailure = failed(400, `ERROR: ${text!}`)
    const response = await execute()

    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain(secret)
  })
  test('answers an upstream 429 without upstream text', async () => {
    upstreamFailure = failed(429, 'upstream detail')
    const response = await execute()

    expect(response.status).toBe(429)
    expect(await response.text()).not.toContain('upstream detail')
  })
  test('asks for a reconnect on an upstream 401 carried in the data', async () => {
    upstreamFailure = failed(401, 'Invalid token')
    const response = await execute()

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: 'supabase_reconnect_required' } })
  })
  test.each([408, 500, 502, undefined])(
    'keeps upstream %s as a server failure without upstream text',
    async (status) => {
      upstreamFailure = failed(status, 'upstream detail')
      const response = await execute()

      // The error handler answers our 502 as 503, which the edge passes through.
      expect(response.status).toBe(503)
      expect(await response.text()).not.toContain('upstream detail')
    },
  )
  test('keeps a failed write tool as a server failure without upstream text', async () => {
    upstreamFailure = failed(400, 'upstream detail')
    const response = await execute({
      tool: 'SUPABASE_APPLY_A_MIGRATION',
      arguments: { ref: REF, query: 'create table public.notes(id int)' },
    })
    const text = await response.text()

    expect(response.status).toBe(503)
    expect(text).toContain('Do not automatically retry a write.')
    expect(text).not.toContain('upstream detail')
  })
  test('runs skills/supabase/scripts/composio.sh end-to-end over local HTTP', async () => {
    const app = buildApp()
    const server = Bun.serve({ port: 0, fetch: (req) => app.fetch(req) })

    try {
      const env = {
        ...process.env,
        NUPHOS_BACKEND_URL: `http://127.0.0.1:${String(server.port)}`,
        NUPHOS_SESSION_ID: 'fixture-session',
        NUPHOS_TOKEN: 'fixture-session-token',
      }
      const writeProc = Bun.spawn(
        [
          'bash',
          SKILL_SCRIPT,
          TEAM.toHexString(),
          BINDING.toHexString(),
          'SUPABASE_UPDATE_PROJECT',
        ],
        {
          env,
          stdin: new Response(JSON.stringify({ ref: REF, name: 'Demo Project' })),
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const [writeExit, writeOut] = await Promise.all([
        writeProc.exited,
        new Response(writeProc.stdout).text(),
      ])

      expect(writeExit).toBe(0)
      expect(JSON.parse(writeOut)).toEqual({ successful: true, data: { name: 'Fixture project' } })

      const refusedProc = Bun.spawn(
        [
          'bash',
          SKILL_SCRIPT,
          TEAM.toHexString(),
          BINDING.toHexString(),
          'SUPABASE_GET_PROJECT_API_KEYS',
        ],
        {
          env,
          stdin: new Response(JSON.stringify({ ref: REF })),
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )

      expect(await refusedProc.exited).not.toBe(0)
    } finally {
      await server.stop(true)
    }
  })
})
