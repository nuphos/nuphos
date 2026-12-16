import { describe, expect, test } from 'bun:test'

import { blockedSonarqubeProxyPathReason, proxySonarqubeRequest } from './sonarqube-proxy'

import type { SonarqubeCredentials, SonarqubeRequestDependencies } from './sonarqube-request'

const credentials: SonarqubeCredentials = {
  baseUrl: 'https://sonar.example.invalid',
  token: 'squ-synthetic-token',
}

describe('blockedSonarqubeProxyPathReason', () => {
  test.each([
    'api/issues/search',
    'api/issues/do_transition',
    'api/issues/assign',
    'api/issues/add_comment',
    'api/issues/set_tags',
    'api/hotspots/search',
    'api/hotspots/change_status',
    'api/hotspots/assign',
    'api/qualitygates/project_status',
    'api/measures/component',
    'api/components/search',
    'api/rules/show',
    'api/project_analyses/search',
    'api/ce/task',
  ])('allows triage and read endpoint %s', (path) => {
    expect(blockedSonarqubeProxyPathReason(path)).toBeNull()
  })

  test.each([
    'api/user_tokens/generate',
    'api/user_tokens/revoke',
    'api/user_tokens/search',
    'api/users/create',
    'api/users/deactivate',
    'api/users/update_identity_provider',
    'api/user_groups/add_user',
    'api/permissions/add_user',
    'api/permissions/apply_template',
    'api/system/restart',
    'api/system/info',
    'api/settings/set',
    'api/settings/values',
    'api/authentication/login',
    'api/alm_settings/list_definitions',
    'api/alm_integrations/set_pat',
    'api/webhooks/create',
    'api/plugins/install',
    'api/marketplace/install',
    'api/editions/set_license',
    'api/projects/delete',
    'api/projects/bulk_delete',
    'api/v2/users-management/users',
    'api/v2/authorizations/groups',
    'api/v2/system/migrations-status',
    'api/v2/dop-translation/dop-settings',
    'api/v2/marketplace/plugins',
    'sessions/login',
    'web_api/list',
    'api/issues/../user_tokens/generate',
    'api/issues/%2e%2e/user_tokens/generate',
    'api/user_tokens%2fgenerate',
    'api/issues/search?foo=bar',
    '',
  ])('blocks disallowed or administrative endpoint %s', (path) => {
    expect(blockedSonarqubeProxyPathReason(path)).not.toBeNull()
  })
})

describe('proxySonarqubeRequest', () => {
  test('injects stored Bearer token, filters request headers, and strips response cookies', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    let capturedHeaders: Headers | undefined
    let capturedBody: string | Uint8Array | undefined

    const deps: SonarqubeRequestDependencies = {
      resolveTarget: async () => ({
        hostname: 'sonar.example.invalid',
        address: '198.51.100.10',
        family: 4,
      }),
      request: async (input) => {
        capturedUrl = input.url.toString()
        capturedMethod = input.method
        capturedHeaders = input.headers
        capturedBody = input.body

        return new Response(
          JSON.stringify({ issue: { key: 'AY-1', resolution: 'FALSE-POSITIVE' } }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Set-Cookie': 'XSRF-TOKEN=secret; HttpOnly',
              'X-Custom-Sonar': 'ok',
            },
          },
        )
      },
    }

    const res = await proxySonarqubeRequest(
      credentials,
      {
        method: 'POST',
        upstreamPath: 'api/issues/do_transition',
        search: '?issue=AY-1&transition=falsepositive',
        headers: new Headers({
          Authorization: 'Bearer caller-supplied',
          Cookie: 'session=caller-cookie',
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        }),
        body: new TextEncoder().encode('issue=AY-1&transition=falsepositive'),
      },
      deps,
    )

    expect(res.status).toBe(200)
    expect(capturedUrl).toBe(
      'https://sonar.example.invalid/api/issues/do_transition?issue=AY-1&transition=falsepositive',
    )
    expect(capturedMethod).toBe('POST')
    expect(capturedHeaders?.get('authorization')).toBe('Bearer squ-synthetic-token')
    expect(capturedHeaders?.get('cookie')).toBeNull()
    expect(capturedHeaders?.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(new TextDecoder().decode(capturedBody as Uint8Array)).toBe(
      'issue=AY-1&transition=falsepositive',
    )
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('x-custom-sonar')).toBe('ok')
    expect(await res.json()).toEqual({ issue: { key: 'AY-1', resolution: 'FALSE-POSITIVE' } })
  })

  test('rejects blocked paths before resolving DNS or sending upstream requests', async () => {
    let called = false
    const deps: SonarqubeRequestDependencies = {
      resolveTarget: async () => {
        called = true
        throw new Error('should not resolve')
      },
      request: async () => {
        called = true
        throw new Error('should not request')
      },
    }

    await expect(
      proxySonarqubeRequest(
        credentials,
        { method: 'POST', upstreamPath: 'api/user_tokens/generate' },
        deps,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'sonarqube_proxy_path_blocked' })
    expect(called).toBe(false)
  })
})
