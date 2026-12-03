import assert from 'node:assert/strict'
import { afterEach, before, mock, test } from 'node:test'

let chooseBotImport: typeof import('./bot-import.ts').chooseBotImport
const target = { teamId: 'team', runtimeId: 'runtime-1', agentRuntime: 'claude-code' as const }
const template = { id: 'starter', version: '1' }

before(async () => {
  mock.module('electron', { namedExports: { dialog: {}, app: {} } })
  mock.module('../account-request.ts', {
    namedExports: { accountSignal: () => {}, stillCurrent: () => {} },
  })
  mock.module('./http.ts', {
    namedExports: {
      agentAccount: () => Promise.resolve({ api: 'https://api.test', token: 'token' }),
      callJson: () => Promise.reject(new Error('unused')),
    },
  })
  mock.module('./bot-templates.ts', {
    namedExports: { botTemplateBundle: () => Promise.resolve(new Uint8Array([80, 75, 5, 6])) },
  })
  ;({ chooseBotImport } = await import('./bot-import.ts'))
})

afterEach(() => mock.restoreAll())

const answer = (response: Response) =>
  mock.method(globalThis, 'fetch', () => Promise.resolve(response))

test('names the size limit when a proxy refuses the upload without JSON', async () => {
  // ingress-nginx's own page for a body over its client_max_body_size.
  answer(new Response('<html><body>413 Request Entity Too Large</body></html>', { status: 413 }))

  await assert.rejects(
    () => chooseBotImport(target, false, template),
    /does not accept a ZIP this large/u,
  )
})

test('keeps the HTTP status when another non-JSON failure hides the reason', async () => {
  answer(new Response('<html>Bad gateway</html>', { status: 503 }))

  await assert.rejects(() => chooseBotImport(target, false, template), /HTTP 503/u)
})

test("shows the server's own reason when it sends one", async () => {
  answer(
    Response.json(
      { error: { code: 'invalid_bot_bundle', message: 'The export is invalid' } },
      { status: 400 },
    ),
  )

  await assert.rejects(() => chooseBotImport(target, false, template), {
    message: 'The export is invalid',
  })
})
