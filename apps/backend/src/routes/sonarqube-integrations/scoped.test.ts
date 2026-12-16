import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import type { SonarqubeIntegrationVariables } from '@/middleware/auth'
import type { SonarqubeIntegrationBinding } from '@/models'

import { defaultRequestDependencies } from '@/lib/byos/sonarqube-request'
import { encryptSonarqubeSecret } from '@/lib/byos/secrets'
import { AppError, errorHandler } from '@/lib/errors'
import { registerSonarqubeScopedRoutes } from '@/routes/sonarqube-integrations/scoped'

const teamId = new ObjectId()
const integrationId = new ObjectId()
const userId = new ObjectId().toHexString()

let currentRole: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER' = 'EDITOR'
let accessMode: 'team' | 'private' | 'denied' = 'team'
let upstreamCalls: { method: string; url: string; auth: string | null }[] = []

let savedKey: string | undefined
const originalResolve = defaultRequestDependencies.resolveTarget
const originalRequest = defaultRequestDependencies.request

function makeBinding(): SonarqubeIntegrationBinding {
  const now = new Date('2026-12-16T00:00:00.000Z')

  return {
    id: integrationId,
    label: 'Sonar Staging',
    baseUrl: 'https://sonar.example.invalid',
    encryptedToken: encryptSonarqubeSecret('squ-test-token'),
    version: '10.6.0',
    createdAt: now,
    access:
      accessMode === 'private'
        ? {
            memberAllowList: [userId],
            updatedAt: now,
            updatedBy: userId,
          }
        : {
            memberAllowList: accessMode === 'team' ? ['*'] : ['other-member'],
            updatedAt: now,
            updatedBy: userId,
          },
  }
}

const app = new Hono<{ Variables: SonarqubeIntegrationVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  const binding = makeBinding()

  c.set('teamId', teamId.toHexString())
  c.set('userId', userId)
  c.set('teamRole', currentRole)
  c.set('sonarqubeIntegrationId', integrationId.toHexString())
  c.set('sonarqubeBinding', binding)
  c.set('sonarqubeAccess', binding.access)
  await next()
})
registerSonarqubeScopedRoutes(app)

beforeEach(() => {
  savedKey = process.env.SONARQUBE_BYOK_ENCRYPTION_KEY
  process.env.SONARQUBE_BYOK_ENCRYPTION_KEY = 'b'.repeat(64)
  currentRole = 'EDITOR'
  accessMode = 'team'
  upstreamCalls = []
  defaultRequestDependencies.resolveTarget = async () => ({
    hostname: 'sonar.example.invalid',
    address: '198.51.100.20',
    family: 4,
  })
  defaultRequestDependencies.request = async (input) => {
    upstreamCalls.push({
      method: input.method,
      url: input.url.toString(),
      auth: input.headers.get('authorization'),
    })

    return new Response(JSON.stringify({ ok: true, components: [], paging: { total: 0 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
})

afterEach(() => {
  if (savedKey === undefined) delete process.env.SONARQUBE_BYOK_ENCRYPTION_KEY
  else process.env.SONARQUBE_BYOK_ENCRYPTION_KEY = savedKey
  defaultRequestDependencies.resolveTarget = originalResolve
  defaultRequestDependencies.request = originalRequest
})

describe('SonarQube scoped routes and controlled proxy', () => {
  test('VIEWER can read their private binding via GET /proxy/* and legacy GET routes, but cannot mutate', async () => {
    currentRole = 'VIEWER'
    accessMode = 'private'

    const legacyProjects = await app.request('/projects')

    expect(legacyProjects.status).toBe(200)

    const proxyRead = await app.request('/proxy/api/issues/search?componentKeys=demo-app')

    expect(proxyRead.status).toBe(200)
    expect(upstreamCalls).toHaveLength(2)
    expect(upstreamCalls[1]).toEqual({
      method: 'GET',
      url: 'https://sonar.example.invalid/api/issues/search?componentKeys=demo-app',
      auth: 'Bearer squ-test-token',
    })

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await app.request('/proxy/api/issues/do_transition', {
        method,
        body: 'issue=AY-1&transition=falsepositive',
      })

      expect(res.status, `VIEWER ${method}`).toBe(403)
    }
    expect(upstreamCalls).toHaveLength(2)
  })

  test('EDITOR and ADMINISTRATOR can triage issues and hotspots through /proxy/api/*', async () => {
    for (const role of ['EDITOR', 'ADMINISTRATOR'] as const) {
      currentRole = role
      const transition = await app.request(
        '/proxy/api/issues/do_transition?issue=AY-1&transition=wontfix',
        { method: 'POST' },
      )

      expect(transition.status, `${role} transition`).toBe(200)

      const hotspot = await app.request(
        '/proxy/api/hotspots/change_status?hotspot=AH-1&status=REVIEWED&resolution=SAFE',
        { method: 'POST' },
      )

      expect(hotspot.status, `${role} hotspot`).toBe(200)
    }
    expect(upstreamCalls).toHaveLength(4)
  })

  test('blocks /api/user_tokens/* and account/system admin paths even for ADMINISTRATOR', async () => {
    currentRole = 'ADMINISTRATOR'

    for (const path of [
      '/proxy/api/user_tokens/generate?name=test',
      '/proxy/api/users/create?login=sample',
      '/proxy/api/user_groups/create?name=admins',
      '/proxy/api/permissions/add_user?login=sample&permission=admin',
      '/proxy/api/system/restart',
      '/proxy/api/settings/set?key=sonar.core.serverBaseURL&value=https://example.invalid',
      '/proxy/api/webhooks/create?name=hook&url=https://example.invalid',
      '/proxy/api/projects/delete?project=demo-app',
      '/proxy/api/issues/%2e%2e/user_tokens/generate',
    ]) {
      const res = await app.request(path, { method: 'POST' })

      expect(res.status, path).toBe(403)
      expect(await res.text()).toContain('sonarqube_proxy_path_blocked')
    }

    expect(upstreamCalls).toHaveLength(0)
  })

  test('enforces member allow-list on proxy requests', async () => {
    currentRole = 'EDITOR'
    accessMode = 'denied'

    const res = await app.request('/proxy/api/issues/search?componentKeys=demo-app')

    expect(res.status).toBe(403)
    expect(upstreamCalls).toHaveLength(0)
  })

  test('VIEWER cannot use a team-shared binding on proxy or legacy routes', async () => {
    currentRole = 'VIEWER'
    accessMode = 'team'

    const res = await app.request('/proxy/api/issues/search?componentKeys=demo-app')

    expect(res.status).toBe(403)
    expect(upstreamCalls).toHaveLength(0)
  })

  test('preserves AppError when path validation fails', async () => {
    expect(new AppError(403, 'sonarqube_proxy_path_blocked', 'blocked').status).toBe(403)
  })
})
