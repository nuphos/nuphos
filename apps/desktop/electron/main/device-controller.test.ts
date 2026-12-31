import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, mock, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-registration-'))

process.env.NUPHOS_CLI_CONFIG = path.join(dir, 'cli.yaml')
process.env.NUPHOS_API_URL = 'http://127.0.0.1:3718'
delete process.env.ATLAS_API_URL
mock.module('./env.ts', { namedExports: { isDev: true } })
mock.module('../client-version.ts', {
  namedExports: { CLIENT_VERSION_HEADER: 'x-test', CLIENT_VERSION_VALUE: 'test' },
})
mock.module('./device-identity.ts', {
  namedExports: {
    readDeviceIdentity: () => ({ deviceId: 'dev-device', label: 'M5', createdAt: '' }),
    setDeviceLabel: () => {
      throw new Error('not used')
    },
  },
})
mock.module('../agent/local-exec.ts', {
  namedExports: { logLocalTool: () => {}, normalizeToolError: String },
})
mock.module('../auth/request-context.ts', {
  namedExports: {
    requestContext: async () => ({
      ...(await import('../auth-session.ts')).authSession.context(),
      token: 'test-token',
    }),
  },
})
mock.module('../fetch-error.ts', {
  namedExports: { tagRequest: () => 'test-request', backendFailure: (e: unknown) => e },
})
mock.module('../vault/conversation.ts', {
  namedExports: {
    openNames: async (teamId: string, entry: { conversationTitle: string }) => ({
      ...entry,
      conversationTitle: `${entry.conversationTitle}, opened for ${teamId}`,
    }),
  },
})

const { setApiUrl } = await import('../api-endpoint.ts')
const { setTokenSource } = await import('../agent/http.ts')
const { listDeviceAudit, syncDeviceRegistration } = await import('./device-controller.ts')
const requests: string[] = []
let answer: unknown = { ok: true }

mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
  requests.push(String(url))

  return Response.json(answer)
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

test('the activity opens the title of each conversation with the key of its own team', async () => {
  setApiUrl(null)
  answer = {
    entries: [
      { teamId: 'acme', conversationTitle: 'sealed 1' },
      { teamId: 'home', conversationTitle: 'sealed 2' },
    ],
    nextCursor: 'next',
  }
  assert.deepEqual(await listDeviceAudit(), {
    entries: [
      { teamId: 'acme', conversationTitle: 'sealed 1, opened for acme' },
      { teamId: 'home', conversationTitle: 'sealed 2, opened for home' },
    ],
    nextCursor: 'next',
  })
  answer = { ok: true }
  requests.length = 0
})

test('a dev Desktop registers locally, but never when its endpoint is Cloud', async () => {
  setApiUrl(null)
  await syncDeviceRegistration()
  assert.deepEqual(requests.splice(0), ['http://127.0.0.1:3718/agent/devices'])
  setApiUrl('https://api.nuphos.ai')
  await syncDeviceRegistration()
  assert.deepEqual(requests, [])
})

test('switching to Cloud while machine metadata is pending cancels registration', async () => {
  setApiUrl(null)
  const registration = syncDeviceRegistration()

  setApiUrl('https://api.nuphos.ai')
  await registration
  assert.deepEqual(requests, [])
})

test('an in-flight registration cannot be redirected to Cloud while reading the token', async () => {
  setApiUrl(null)
  let resolveToken!: (token: string) => void
  let tokenRead!: () => void
  const token = new Promise<string>((resolve) => {
    resolveToken = resolve
  })
  const readingToken = new Promise<void>((resolve) => {
    tokenRead = resolve
  })

  setTokenSource(() => {
    tokenRead()

    return token
  })
  const registration = syncDeviceRegistration()

  await readingToken
  setApiUrl('https://api.nuphos.ai')
  resolveToken('test-token')
  await registration
  assert.deepEqual(requests, ['http://127.0.0.1:3718/agent/devices'])
})
