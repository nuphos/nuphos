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
const SKILL_SCRIPT = resolve(
  import.meta.dir,
  '../../lib/agent/builtin-skills/skills/figma/scripts/composio.sh',
)
let selected: string[] | undefined
let allowList: string[] | undefined
let calls: { url: string; body: unknown }[]
let currentTeam = TEAM
let remoteStatus = 'ACTIVE'
const realFetch = globalThis.fetch
const saved = { ...config.byos.composio }

useModels({
  teamByosBindings: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      filter._id.equals(TEAM)
        ? {
            _id: TEAM,
            figmaIntegrations: [
              {
                id: BINDING,
                label: 'Fixture account',
                handle: 'fixture',
                figmaUserId: 'user',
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
  getAgentCredentialAccess: async () => ({ figmaIntegrationIds: selected }),
})
const { figmaScoped } = await import('./figma')
const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_figma')

afterAll(() => authConfigSpy.mockRestore())

beforeEach(() => {
  selected = [BINDING.toHexString()]
  allowList = [MEMBER]
  currentTeam = TEAM
  remoteStatus = 'ACTIVE'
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
              toolkit: { slug: 'figma' },
              auth_config: { id: 'ac_figma' },
            }
          : { successful: true, data: { name: 'Fixture file' } },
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
  app.route('/teams/:teamId/figma-integrations/:integrationId', figmaScoped.mount())
  app.route('/figma-integrations/:integrationId', figmaScoped.mount())

  return app
}

function execute(
  body: unknown = { tool: 'FIGMA_GET_FILE_METADATA', arguments: { file_key: 'AbCdEf0123456789' } },
) {
  return buildApp().request(`/figma-integrations/${BINDING.toHexString()}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('session-scoped Figma execution', () => {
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
          tool: 'FIGMA_GET_FILE_METADATA',
          arguments: { file_key: 'AbCdEf0123456789' },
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
  test.each([
    'FIGMA_CREATE_A_WEBHOOK',
    'FIGMA_CREATE_MODIFY_DELETE_VARIABLES',
    'FIGMA_DOWNLOAD_FIGMA_IMAGES',
  ])('refuses %s, which is not on the allow-list', async (tool) => {
    expect((await execute({ tool, arguments: { file_key: 'AbCdEf0123456789' } })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  test('posts a comment through the same gate as a read', async () => {
    const response = await execute({
      tool: 'FIGMA_ADD_A_COMMENT_TO_A_FILE',
      arguments: { file_key: 'AbCdEf0123456789', message: 'Spacing looks off here' },
    })

    expect(response.status).toBe(200)
    expect(calls[1]?.url).toEndWith('/tools/execute/FIGMA_ADD_A_COMMENT_TO_A_FILE')
    expect(calls[1]?.body).toMatchObject({
      version: '20261101_00',
      connected_account_id: 'ca_fixture',
      arguments: { file_key: 'AbCdEf0123456789', message: 'Spacing looks off here' },
    })
  })
  test('denies a comment when the session has not selected the account', async () => {
    selected = []
    expect(
      (
        await execute({
          tool: 'FIGMA_ADD_A_COMMENT_TO_A_FILE',
          arguments: { file_key: 'AbCdEf0123456789', message: 'hi' },
        })
      ).status,
    ).toBe(403)
    expect(calls).toHaveLength(0)
  })
  test('forwards typed arguments to the pinned toolkit version', async () => {
    const response = await execute({
      tool: 'FIGMA_RENDER_IMAGES_OF_FILE_NODES',
      arguments: { file_key: 'AbCdEf0123456789', ids: '12:345,I1:2;3:4', scale: 2 },
    })

    expect(response.status).toBe(200)
    expect(calls[1]?.url).toEndWith('/tools/execute/FIGMA_RENDER_IMAGES_OF_FILE_NODES')
    expect(calls[1]?.body).toMatchObject({
      version: '20261101_00',
      arguments: { file_key: 'AbCdEf0123456789', ids: '12:345,I1:2;3:4', scale: 2, format: 'png' },
    })
  })
  test('refuses a URL in place of a file key', async () => {
    const response = await execute({
      tool: 'FIGMA_GET_FILE_METADATA',
      arguments: { file_key: 'https://evil.example/design/AbCdEf0123456789' },
    })

    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  test('runs skills/figma/scripts/composio.sh end-to-end over local HTTP', async () => {
    const app = buildApp()
    const server = Bun.serve({ port: 0, fetch: (req) => app.fetch(req) })

    try {
      const env = {
        ...process.env,
        NUPHOS_BACKEND_URL: `http://127.0.0.1:${String(server.port)}`,
        NUPHOS_SESSION_ID: 'fixture-session',
        NUPHOS_TOKEN: 'fixture-session-token',
      }
      const okProc = Bun.spawn(
        [
          'bash',
          SKILL_SCRIPT,
          TEAM.toHexString(),
          BINDING.toHexString(),
          'FIGMA_GET_VERSIONS_OF_A_FILE',
        ],
        {
          env,
          stdin: new Response(JSON.stringify({ file_key: 'AbCdEf0123456789' })),
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const [okExit, okOut] = await Promise.all([okProc.exited, new Response(okProc.stdout).text()])

      expect(okExit).toBe(0)
      expect(JSON.parse(okOut)).toEqual({ successful: true, data: { name: 'Fixture file' } })

      const refusedProc = Bun.spawn(
        ['bash', SKILL_SCRIPT, TEAM.toHexString(), BINDING.toHexString(), 'FIGMA_CREATE_A_WEBHOOK'],
        {
          env,
          stdin: new Response(JSON.stringify({})),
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
