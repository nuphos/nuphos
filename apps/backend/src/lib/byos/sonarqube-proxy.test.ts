import { describe, expect, test } from 'bun:test'

import {
  blockedSonarqubeProxyPathReason,
  proxySonarqubeRequest,
  SONARQUBE_PROXY_READ_PATHS,
  SONARQUBE_PROXY_WRITE_PATHS,
} from './sonarqube-proxy'

import type { SonarqubeCredentials, SonarqubeRequestDependencies } from './sonarqube-request'

const credentials: SonarqubeCredentials = {
  baseUrl: 'https://sonar.example.invalid',
  token: 'squ-synthetic-token',
}

describe('blockedSonarqubeProxyPathReason', () => {
  test.each([...SONARQUBE_PROXY_READ_PATHS])('allows GET on read endpoint %s', (path) => {
    expect(blockedSonarqubeProxyPathReason('GET', path)).toBeNull()
    expect(blockedSonarqubeProxyPathReason('POST', path)).not.toBeNull()
  })

  test.each([...SONARQUBE_PROXY_WRITE_PATHS])('allows POST on triage write endpoint %s', (path) => {
    expect(blockedSonarqubeProxyPathReason('POST', path)).toBeNull()
    expect(blockedSonarqubeProxyPathReason('GET', path)).not.toBeNull()
  })

  test.each([
    ['GET', 'api/v2/users-management;x/users'],
    ['GET', 'api/v2;x/users-management/users'],
    ['GET', 'api/settings;a/values'],
    ['POST', 'api/issues/do_transition;x=1'],
    ['GET', 'api/issues/search;jsessionid=1'],
    ['POST', 'api/user_tokens/generate'],
    ['POST', 'api/users/create'],
    ['POST', 'api/projects/update_visibility'],
    ['POST', 'api/projects/update_key'],
    ['POST', 'api/project_branches/delete'],
    ['POST', 'api/qualitygates/destroy'],
    ['POST', 'api/rules/delete'],
    ['POST', 'api/emails/send'],
    ['POST', 'api/ce/submit'],
    ['GET', 'api/audit_logs/download'],
    ['GET', 'api/project_badges/token'],
    ['GET', 'api/v2/clean-code-policy/rules'],
    ['POST', 'api/issues/../user_tokens/generate'],
    ['POST', 'api/issues/%2e%2e/user_tokens/generate'],
    ['GET', 'api/issues/%73earch'],
    ['GET', 'api/ISSUES/search'],
    ['GET', 'api/issues/search?foo=bar'],
    ['DELETE', 'api/issues/delete_comment'],
    ['PUT', 'api/issues/assign'],
    ['GET', ''],
  ] as const)('rejects %s %s outside the exact allow-list', (method, path) => {
    expect(blockedSonarqubeProxyPathReason(method, path)).not.toBeNull()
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
    expect(capturedHeaders?.get('accept-encoding')).toBe('identity')
    expect(capturedHeaders?.get('cookie')).toBeNull()
    expect(capturedHeaders?.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(new TextDecoder().decode(capturedBody as Uint8Array)).toBe(
      'issue=AY-1&transition=falsepositive',
    )
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('x-custom-sonar')).toBe('ok')
    expect(await res.json()).toEqual({ issue: { key: 'AY-1', resolution: 'FALSE-POSITIVE' } })
  })

  test('rejects non-allow-listed and matrix-param paths before resolving DNS or sending upstream requests', async () => {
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

    for (const [method, path] of [
      ['POST', 'api/user_tokens/generate'],
      ['GET', 'api/v2/users-management;x/users'],
      ['POST', 'api/projects/update_visibility'],
      ['GET', 'api/audit_logs/download'],
    ] as const) {
      await expect(
        proxySonarqubeRequest(credentials, { method, upstreamPath: path }, deps),
      ).rejects.toMatchObject({ status: 403, code: 'sonarqube_proxy_path_blocked' })
    }
    expect(called).toBe(false)
  })
})
