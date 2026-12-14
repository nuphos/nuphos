import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import { after, before, test } from 'node:test'

import { followPodLog, lineSink, skipReplayed } from './follow-log.ts'

import type { AddressInfo } from 'node:net'
import type * as Undici from 'undici'

// The undici client-node 2 sends its requests with, whose Agent ends a silent
// body after `bodyTimeout`. A short timeout here stands in for its 300 s default.
const require = createRequire(import.meta.url)
const undici = createRequire(require.resolve('@kubernetes/client-node'))('undici') as typeof Undici
const BODY_TIMEOUT_MS = 100
// undici checks timeouts on a coarse clock, so a body times out about 1 s after its last data.
const SILENCE_MS = 2_000

type Reply = (res: http.ServerResponse) => void
let reply: Reply = () => {}
let server: http.Server
let serverUrl = ''

before(async () => {
  server = http.createServer((_req, res) => reply(res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  serverUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})

after(() => {
  server.closeAllConnections()
  server.close()
})

const config = () => ({
  getCurrentCluster: () => ({ name: 'test', server: serverUrl, skipTLSVerify: true }),
  applySecurityAuthentication: async (ctx: { setDispatcher(dispatcher: unknown): void }) => {
    ctx.setDispatcher(new undici.Agent({ bodyTimeout: BODY_TIMEOUT_MS }))
  },
})
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const target = { namespace: 'ns', podName: 'web-1', containerName: 'app' }

/** Follows the log, collecting what reaches the sink and how the body ended. */
async function follow() {
  const text: string[] = []
  let resolveEnd: (error: Error | undefined) => void = () => {}
  const ended = new Promise<Error | undefined>((resolve) => {
    resolveEnd = resolve
  })
  const ctrl = await followPodLog(
    config() as never,
    target,
    lineSink((t) => text.push(t)),
    { follow: true, timestamps: true },
    (error) => resolveEnd(error),
  )

  return { ctrl, text, ended }
}

test('the test dispatcher does end a silent body, as client-node 2 would', async () => {
  reply = (res) => {
    res.writeHead(200)
    res.write('2026-01-01T00:00:01Z first\n')
  }
  const response = await undici.fetch(serverUrl, {
    dispatcher: new undici.Agent({ bodyTimeout: BODY_TIMEOUT_MS }),
  })

  await assert.rejects(response.text())
})

test('a followed container can stay silent past the body timeout', async () => {
  let res: http.ServerResponse | undefined

  reply = (r) => {
    res = r
    r.writeHead(200)
    r.write('2026-01-01T00:00:01Z first\n')
  }
  const { text, ended } = await follow()

  await sleep(SILENCE_MS)
  res?.end('2026-01-01T00:00:09Z after the silence\n')
  assert.equal(await ended, undefined, 'the body ends cleanly')
  assert.deepEqual(text, ['2026-01-01T00:00:01Z first', '2026-01-01T00:00:09Z after the silence'])
})

test('a dropped connection is reported to onEnd instead of thrown', async () => {
  reply = (res) => {
    res.writeHead(200)
    res.write('2026-01-01T00:00:01Z first\n', () => res.destroy())
  }
  const { text, ended } = await follow()

  assert.ok((await ended) instanceof Error)
  assert.deepEqual(text, ['2026-01-01T00:00:01Z first'])
})

test('stopping a stream is reported to onEnd instead of thrown', async () => {
  reply = (res) => {
    res.writeHead(200)
    res.write('2026-01-01T00:00:01Z first\n')
  }
  const { ctrl, ended } = await follow()

  ctrl.abort()
  assert.ok((await ended) instanceof Error)
})

test('a refused request rejects with the API server’s message', async () => {
  reply = (res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({ kind: 'Status', code: 400, message: 'container "app" is waiting to start' }),
    )
  }
  await assert.rejects(follow(), { code: 400, message: /container "app" is waiting to start/ })
  reply = (res) => {
    res.writeHead(403)
    res.end('{}')
  }
  await assert.rejects(follow(), { code: 403 })
})

test('lines a resumed stream sends again are skipped', () => {
  const isFresh = skipReplayed('2026-01-01T00:00:02.25Z')

  assert.equal(isFresh('2026-01-01T00:00:02Z'), false)
  assert.equal(isFresh('2026-01-01T00:00:02.25Z'), false)
  assert.equal(isFresh(null), false)
  assert.equal(isFresh('2026-01-01T00:00:02.250000001Z'), true)
  // Once past the resume point, every line is kept.
  assert.equal(isFresh(null), true)
  assert.equal(isFresh('2026-01-01T00:00:01Z'), true)
  assert.equal(skipReplayed(undefined)(null), true)
})
