import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, mock, test } from 'node:test'

import { parseAtlasError } from '../../src/api/errors.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clusters-'))

process.env.NUPHOS_CLI_CONFIG = path.join(dir, 'cli.yaml')
process.env.NUPHOS_API_URL = 'https://a.example.test'

mock.module('../analytics.ts', { namedExports: { captureMain: () => undefined } })
mock.module('../client-version.ts', {
  namedExports: { CLIENT_VERSION_HEADER: 'x-test', CLIENT_VERSION_VALUE: 'test' },
})
mock.module('../main/i18n.ts', { namedExports: { mainLanguage: () => 'en' } })

const { authSession } = await import('../auth-session.ts')
const { getAwsClusterKubeconfig } = await import('./clusters.ts')

after(() => fs.rmSync(dir, { recursive: true, force: true }))

/** The error the window reads after the backend answers a kubeconfig request with `response`. */
async function errorFor(response: Response) {
  authSession.set('tok-1', 'u1')
  mock.method(globalThis, 'fetch', () => Promise.resolve(response))
  const failure = await getAwsClusterKubeconfig('team', 'account', 'demo').then(
    () => assert.fail('the request to fail'),
    (error: unknown) => error,
  )

  assert.ok(failure instanceof Error)

  // Electron keeps only the message, behind its own prefix.
  return parseAtlasError(
    new Error(`Error invoking remote method 'atlas:useAwsCluster': Error: ${failure.message}`),
  )
}

for (const [status, code, message] of [
  [404, 'account_not_bound', 'AWS account is not bound to this team'],
  [401, 'unauthorized', 'Invalid or expired token'],
  [403, 'forbidden', 'Not a member of this team'],
] as const)
  test(`a kubeconfig refused with ${code} keeps its message and code`, async () => {
    const error = await errorFor(Response.json({ error: { message, code } }, { status }))

    assert.deepEqual(error, { message, code })
  })

test('a refused kubeconfig keeps the details', async () => {
  const refused = { message: 'Invalid input', code: 'invalid', details: { field: 'region' } }

  assert.deepEqual(await errorFor(Response.json({ error: refused }, { status: 400 })), refused)
})

test('a failure that is not JSON still names the HTTP status', async () => {
  const error = await errorFor(new Response('<html>Bad Gateway</html>', { status: 502 }))

  assert.match(error.message, /HTTP 502$/)
  assert.equal(error.code, undefined)
})

test('a failure without a code still shows the backend message', async () => {
  const error = await errorFor(
    Response.json({ error: { message: 'Try again later' } }, { status: 503 }),
  )

  assert.match(error.message, /Try again later$/)
  assert.equal(error.code, undefined)
})

test('a kubeconfig that loads is returned with its expiry', async () => {
  authSession.set('tok-1', 'u1')
  mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      new Response('apiVersion: v1', {
        headers: { 'x-kubeconfig-expires-at': '2026-01-01T00:00:00Z' },
      }),
    ),
  )

  assert.deepEqual(await getAwsClusterKubeconfig('team', 'account', 'demo'), {
    yaml: 'apiVersion: v1',
    expiresAt: '2026-01-01T00:00:00Z',
  })
})
