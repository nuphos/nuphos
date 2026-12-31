import { createServer } from 'node:http'

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'

import { forwardMcpHttpRequest } from './proxy'
import { listRemoteMcpDeclaration } from './remote-declaration'

import type { IncomingHttpHeaders, Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const TOKEN = 'upstream-s3cret-value'
const allowPrivateHosts = config.byos.outbound.allowPrivateHosts
const received: IncomingHttpHeaders[] = []
let challenge = ''
let upstream: Server
let url = ''

beforeAll(async () => {
  config.byos.outbound.allowPrivateHosts = true
  upstream = createServer((req, res) => {
    received.push(req.headers)
    res.writeHead(401, { 'www-authenticate': challenge }).end(`rejected ${TOKEN}`)
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}/mcp?key=${TOKEN}`
})

afterAll(() => {
  config.byos.outbound.allowPrivateHosts = allowPrivateHosts
  upstream.close()
})

async function listFailure(headers: { name: string; value: string }[] = []): Promise<string> {
  return await listRemoteMcpDeclaration(url, headers).then(
    () => '',
    (err: Error) => err.message,
  )
}

async function proxied(method: string, status: number, wwwAuthenticate?: string) {
  const lines: string[] = []
  const warn = spyOn(console, 'warn').mockImplementation((line: unknown) => {
    lines.push(String(line))
  })
  const sent: Headers[] = []

  try {
    const res = await forwardMcpHttpRequest(
      new Request('http://backend.test/mcp', { method }),
      url,
      new Headers({ authorization: `Bearer ${TOKEN}` }),
      (_url, init) => {
        sent.push(new Headers(init?.headers))
        const headers: Record<string, string> = wwwAuthenticate
          ? { 'www-authenticate': wwwAuthenticate }
          : {}

        return Promise.resolve(new Response(null, { status, headers }))
      },
      { mcp_server_id: 'server-1' },
    )

    return { res, sent, lines }
  } finally {
    warn.mockRestore()
  }
}

describe('outbound MCP User-Agent', () => {
  test('the tool list read sends the product name only', async () => {
    received.length = 0
    await listFailure()

    expect(received[0]?.['user-agent']).toBe('Nuphos')
  })

  test('a User-Agent from the static headers wins', async () => {
    received.length = 0
    await listFailure([{ name: 'User-Agent', value: 'team-gateway' }])

    expect(received[0]?.['user-agent']).toBe('team-gateway')
  })

  test('a proxied call sends the product name only', async () => {
    const { sent } = await proxied('POST', 200)

    expect(sent[0]?.get('user-agent')).toBe('Nuphos')
  })
})

describe('rejected MCP calls', () => {
  test('the tool list failure names the status and the error code, and nothing else', async () => {
    challenge = `Bearer realm="${TOKEN}", error="invalid_token", error_description="${TOKEN}"`

    expect(await listFailure()).toBe(
      'the server answered HTTP 401 (WWW-Authenticate error: invalid_token)',
    )
  })

  test.each([
    `Bearer error="${TOKEN}"`,
    'Bearer error="made_up_code"',
    'Bearer error_description="invalid_token"',
    'Bearer resource_metadata="https://mcp.example.com/?error=invalid_token"',
  ])('keeps only the status for %s', async (header) => {
    challenge = header

    expect(await listFailure()).toBe('the server answered HTTP 401')
  })

  test('a proxied rejection is logged without the URL, token or server text', async () => {
    const { res, lines } = await proxied(
      'POST',
      403,
      `Bearer error=insufficient_scope, error_description="${TOKEN}"`,
    )

    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toBeNull()
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({
        event: 'mcp.upstream.rejected',
        mcp_server_id: 'server-1',
        method: 'POST',
        upstream_status: 403,
        www_authenticate_error: 'insufficient_scope',
      }),
    ])
    expect(lines.join('\n')).not.toContain(TOKEN)
  })

  test.each(['GET', 'DELETE'])('does not log the 405 a server may answer to %s', async (method) => {
    const { lines } = await proxied(method, 405)

    expect(lines).toEqual([])
  })
})
