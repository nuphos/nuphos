import assert from 'node:assert/strict'
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, before, mock, test } from 'node:test'

import { strFromU8, unzipSync } from 'fflate'

let chooseBotImport: typeof import('./bot-import.ts').chooseBotImport
let previewStarterBot: typeof import('./bot-import.ts').previewStarterBot
const target = { teamId: 'team', runtimeId: 'runtime-1', agentRuntime: 'claude-code' as const }
const template = { id: 'starter', version: '1' }
let picked = ''
const dialog = {
  showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [picked] }),
}

before(async () => {
  mock.module('electron', { namedExports: { dialog, app: {} } })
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
  ;({ chooseBotImport, previewStarterBot } = await import('./bot-import.ts'))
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

test('a picked ZIP over 100 MB is refused, and one of exactly 100 MB is sent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-import-'))

  try {
    picked = join(dir, 'export.zip')
    await writeFile(picked, '')
    await truncate(picked, 100_000_001)
    await assert.rejects(() => chooseBotImport(target, false), /Choose a ZIP smaller than 100 MB/u)
    await truncate(picked, 100_000_000)
    answer(
      Response.json({ error: { code: 'invalid_bot_bundle', message: 'sent' } }, { status: 400 }),
    )
    await assert.rejects(() => chooseBotImport(target, false), /sent/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the starter Bot is previewed under the picked name, which its template never overrides', async () => {
  const sent = mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json({ id: 'batch', items: [] })),
  )

  await previewStarterBot(target, { name: 'Ada', locale: 'en', connectorNames: [] })

  const body = sent.mock.calls[0]!.arguments[1]!.body as Uint8Array
  const manifest = JSON.parse(strFromU8(unzipSync(body)['manifest.json']!)) as {
    bots: { name: string; instructions: string }[]
  }

  // Apply starts the Bot's first turn, which introduces it by this name (#7009).
  assert.equal(manifest.bots[0]!.name, 'Ada')
  assert.doesNotMatch(manifest.bots[0]!.instructions, /Nubie the First/u)
})
