import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'

import { requestOnce } from './chromium-fetch.ts'

import type { ClientRequestConstructorOptions, Net } from 'electron'

type Sent = ClientRequestConstructorOptions & { body: string; aborted: boolean }

/** `net` whose request answers as `answer` says once it is sent. */
function fakeNet(answer: (request: EventEmitter) => void) {
  const sent: Sent[] = []
  const net = {
    request: (options: ClientRequestConstructorOptions) => {
      const one: Sent = { ...options, body: '', aborted: false }

      sent.push(one)

      return Object.assign(new EventEmitter(), {
        write: (chunk: string) => {
          one.body += chunk
        },
        abort: () => {
          one.aborted = true
        },
        end(this: EventEmitter) {
          setImmediate(() => answer(this))
        },
      })
    },
  }

  return { net: net as unknown as Net, sent }
}

const url = 'https://gw.example/v1/models'

function ask(answer: (request: EventEmitter) => void, signal = new AbortController().signal) {
  const { net, sent } = fakeNet(answer)
  const init = { method: 'POST', headers: { a: 'b' }, body: '{}', signal }

  return { sent, response: requestOnce(net, url, init) }
}

test('one request through Chromium answers with the redirect itself', async () => {
  // Chromium then cancels the request it was not told to follow, which changes nothing.
  const moved = ask((request) => {
    request.emit('redirect', 302, 'GET', 'https://other.example/', {})
    request.emit('error', new Error('Redirect was cancelled'))
  })
  const redirect = await moved.response

  assert.deepEqual([redirect.status, redirect.statusText], [302, 'Found'])
  assert.equal(redirect.headers.get('location'), 'https://other.example/')
  assert.deepEqual(moved.sent, [
    { url, method: 'POST', headers: { a: 'b' }, redirect: 'manual', body: '{}', aborted: false },
  ])

  const answered = await ask((request) =>
    request.emit(
      'response',
      Object.assign(Readable.from([Buffer.from('{"data":[]}')]), {
        statusCode: 200,
        statusMessage: 'OK',
      }),
    ),
  ).response

  assert.deepEqual([answered.status, await answered.json()], [200, { data: [] }])

  await assert.rejects(
    ask((request) => request.emit('error', new Error('net::ERR_CONNECTION_REFUSED'))).response,
    /REFUSED/u,
  )

  const stop = new AbortController()
  const slow = ask(() => stop.abort(), stop.signal)

  await assert.rejects(slow.response, /stopped/u)
  assert.equal(slow.sent[0]?.aborted, true)
})
