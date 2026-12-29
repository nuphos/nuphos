import { describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'

import { AppError, errorHandler, notFoundHandler } from '@/lib/errors'

describe('notFoundHandler', () => {
  test('labels router 404s route_not_found, separate from missing-record not_found', async () => {
    const app = new Hono()

    app.notFound(notFoundHandler)

    const res = await app.request('/teams/abc/missing-resource')

    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: { code: string; message: string } }

    expect(body.error.code).toBe('route_not_found')
    // decideErrorToast (apps/desktop/src/api.ts) also matches this message shape
    // to suppress router 404s from backends released before the code existed.
    expect(body.error.message).toMatch(/^Route [A-Z]+ \S* not found$/)
  })
})

function appThrowing(err: unknown): Hono {
  const app = new Hono()

  app.onError(errorHandler)
  app.get('/', () => {
    throw err
  })

  return app
}

describe('errorHandler', () => {
  // Cloudflare swaps an origin 502/504 for its own page and drops this body.
  test('answers our own upstream 502 with 503 and keeps our JSON body', async () => {
    const res = await appThrowing(
      new AppError(502, 'tailscale_api_error', 'token revoked'),
    ).request('/')

    expect(res.status).toBe(503)
    const body = (await res.json()) as { error: { code: string; message: string } }

    expect(body.error).toMatchObject({ code: 'tailscale_api_error', message: 'token revoked' })
  })

  test('answers a cloud SDK 4xx with 503 cloud_api_error and the upstream status', async () => {
    const err = Object.assign(new Error('PERMISSION_DENIED: unable to impersonate'), {
      response: { status: 403 },
    })
    const res = await appThrowing(err).request('/')

    expect(res.status).toBe(503)
    const body = (await res.json()) as { error: { code: string; upstreamStatus: number } }

    expect(body.error).toMatchObject({ code: 'cloud_api_error', upstreamStatus: 403 })
  })

  test('says why it refused a WebSocket in a header, which its client can read', async () => {
    const app = appThrowing(new AppError(409, 'agent_instance_failed', 'It’s off.\nTry later.'))
    const refused = await app.request('/', { headers: { upgrade: 'websocket' } })

    expect(refused.status).toBe(409)
    expect(decodeURIComponent(refused.headers.get('x-nuphos-refusal') ?? '')).toBe(
      'It’s off.\nTry later.',
    )
    expect((await app.request('/')).headers.has('x-nuphos-refusal')).toBe(false)
  })

  test('leaves other statuses unchanged', async () => {
    const res = await appThrowing(new AppError(409, 'conflict', 'taken')).request('/')

    expect(res.status).toBe(409)
  })
})

describe('http.request.error log level', () => {
  async function loggedLevel(err: AppError): Promise<string | undefined> {
    const warn = spyOn(console, 'warn').mockImplementation(() => null)
    const error = spyOn(console, 'error').mockImplementation(() => null)

    try {
      await appThrowing(err).request('/')
      const lines = [...warn.mock.calls, ...error.mock.calls].map(
        (call) => JSON.parse(String(call[0])) as { event: string; level: string },
      )

      return lines.find((line) => line.event === 'http.request.error')?.level
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  }

  // A deployment that left a feature unconfigured must not page error alerts.
  test('logs a feature this deployment did not configure at warn', async () => {
    const level = await loggedLevel(
      new AppError(503, 'knowledge_not_configured', 'The knowledge service is not configured'),
    )

    expect(level).toBe('warn')
  })

  test('keeps other server errors at error', async () => {
    expect(await loggedLevel(new AppError(503, 'memory_unavailable', 'down'))).toBe('error')
  })
})

describe('a WebSocket upgrade the client abandoned', () => {
  // Bun's server.upgrade returns false once the client has gone, e.g. a computer
  // redialing its tunnel; Hono then throws. That is the client's abort, not ours.
  test('answers 499 client_closed instead of a 500', async () => {
    const app = new Hono()

    app.onError(errorHandler)
    app.get('/ws', (c) => upgradeWebSocket(c, {}))

    const res = await app.request(
      '/ws',
      { headers: { upgrade: 'websocket' } },
      {
        upgrade: () => false,
      },
    )

    expect(res.status).toBe(499)
  })
})

describe('cloud provider routes', () => {
  const team = '/teams/:teamId'
  const agent = `/agent-sessions/:sessionId${team}`

  test.each([
    [
      `${agent}/aws-accounts/:accountId/credentials`,
      { name: 'RequestTimeoutException', $metadata: { httpStatusCode: 400 } },
      503,
      'cloud_transient_error',
    ],
    [
      `${team}/aws-accounts/:accountId/credentials`,
      { $retryable: {}, $metadata: { httpStatusCode: 400 } },
      503,
      'cloud_transient_error',
    ],
    [
      `${team}/gcp-projects/:projectId/credentials`,
      { response: { status: 408 } },
      503,
      'cloud_transient_error',
    ],
    [
      '/:sessionId/teams/:teamId/aws-accounts/:accountId/credentials',
      { $metadata: { httpStatusCode: 403 } },
      409,
      'aws_access_denied',
    ],
    [
      `${agent}/aws-accounts/:accountId/credentials`,
      { $metadata: { httpStatusCode: 403 } },
      409,
      'aws_access_denied',
    ],
    [
      `${team}/gcp-projects/:projectId/credentials`,
      { response: { status: 404 } },
      404,
      'gcp_not_found',
    ],
    [`${agent}/gcp-projects/:projectId/credentials`, { code: 401 }, 409, 'gcp_permission_denied'],
    [`${team}/azure-accounts/:accountId/credentials`, { status: 412 }, 409, 'azure_conflict'],
    [`${team}/aws-accounts/:accountId/ec2-instances`, { status: 422 }, 400, 'aws_invalid_request'],
    [`${agent}/jira-sites/:bindingId/credentials`, { status: 403 }, 503, 'cloud_api_error'],
  ] as const)('%s handles %j', async (path, fields, status, code) => {
    const app = new Hono()

    app.onError(errorHandler)
    app.get(path, () => {
      throw Object.assign(new Error('provider message'), fields)
    })
    const res = await app.request(path.replaceAll(/:\w+/g, 'id'))

    const body = await res.json()

    expect({ status: res.status, body }).toMatchObject({
      status,
      body: { error: { code, message: 'provider message', upstreamStatus: expect.any(Number) } },
    })
  })

  test('AWS can throttle with 400 while keeping the original status and retry delay', async () => {
    const app = new Hono()

    app.onError(errorHandler)
    app.get(`${agent}/aws-accounts/:accountId/credentials`, () => {
      throw Object.assign(new Error('too many requests'), {
        name: 'ThrottlingException',
        $metadata: { httpStatusCode: 400 },
        $response: { headers: { 'retry-after': '12' } },
      })
    })
    const res = await app.request('/agent-sessions/s/teams/t/aws-accounts/a/credentials')

    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('12')
    expect(await res.json()).toMatchObject({
      error: { code: 'cloud_rate_limited', upstreamStatus: 400 },
    })
  })

  test('passes the rate limit retry delay through on the agent credential route', async () => {
    const app = new Hono()

    app.onError(errorHandler)
    app.get(`${agent}/gcp-projects/:projectId/credentials`, () => {
      throw Object.assign(new Error('slow down'), {
        response: { status: 429, headers: new Headers({ 'Retry-After': '30' }) },
      })
    })
    const res = await app.request('/agent-sessions/s/teams/t/gcp-projects/p/credentials')

    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(await res.json()).toMatchObject({
      error: { code: 'cloud_rate_limited', upstreamStatus: 429 },
    })
  })
})
