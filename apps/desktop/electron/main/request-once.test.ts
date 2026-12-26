import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'

import { requestOnce } from './request-once.ts'

import type { Requester } from './request-once.ts'

type Options = Parameters<Requester['request']>[0]
type Sent = Options & { body: string; aborted: boolean }

/** `net` whose request answers as `answer` says once it is sent. */
function fakeNet(answer: (request: EventEmitter) => void) {
  const sent: Sent[] = []
  const net = {
    request: (options: Options) => {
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

  return { net: net as unknown as Requester, sent }
}

const response = (statusCode: number, statusMessage: string, headers = {}) =>
  Object.assign(Readable.from([Buffer.from('{"data":[]}')]), { statusCode, statusMessage, headers })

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

  const answered = await ask((request) => request.emit('response', response(200, 'OK'))).response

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

test('an answer Response does not take fails the request and stops it', async () => {
  const answers: [string, (request: EventEmitter) => void][] = [
    ['a status', (request) => request.emit('response', response(999, 'Odd'))],
    ['a reason', (request) => request.emit('response', response(401, '未授权'))],
    ['an address', (request) => request.emit('redirect', 302, 'GET', 'https://例.example/', {})],
  ]

  for (const [name, answer] of answers) {
    const odd = ask(answer)

    await assert.rejects(odd.response, /RangeError|TypeError/u, name)
    assert.equal(odd.sent[0]?.aborted, true, name)
  }
})

test('a signal that has already aborted fails the request before it is made', async () => {
  const stop = new AbortController()

  stop.abort(new Error('closed'))
  const late = ask(() => {}, stop.signal)

  await assert.rejects(late.response, /closed/u)
  assert.equal(late.sent.length, 0)
})

test('the response headers are carried over', async () => {
  // As Electron gives them: a repeat joined into one string, except Set-Cookie.
  const headers = {
    'content-type': 'application/json',
    'content-length': '11',
    vary: 'a, b',
    'set-cookie': ['a=1', 'b=2'],
    // A byte that is not UTF-8 arrives as this, which Headers does not take.
    'x-odd': 'caf\uFFFD',
  }
  const answered = await ask((request) =>
    request.emit('response', response(200, 'OK', headers)),
  ).response

  assert.equal(answered.headers.get('content-type'), 'application/json')
  assert.equal(answered.headers.get('content-length'), '11')
  assert.equal(answered.headers.get('vary'), 'a, b')
  assert.deepEqual(answered.headers.getSetCookie(), ['a=1', 'b=2'])
  assert.equal(answered.headers.has('x-odd'), false)
  assert.deepEqual(await answered.json(), { data: [] })
})

test('headers of an encoding Chromium already decoded are left out', async () => {
  const read = async (encoding: string) => {
    const headers = { 'content-encoding': encoding, 'content-length': '29' }
    const { response: answered } = ask((request) =>
      request.emit('response', response(200, 'OK', headers)),
    )

    return [...(await answered).headers.keys()]
  }

  for (const decoded of ['gzip', 'X-GZIP', 'br', 'deflate', 'zstd', 'gzip, br'])
    assert.deepEqual(await read(decoded), [], decoded)
  // With one it does not know, Chromium passes the body through as sent.
  for (const kept of ['identity', 'compress', 'gzip, made-up'])
    assert.deepEqual(await read(kept), ['content-encoding', 'content-length'], kept)
})

test('a redirect keeps its headers, with where it leads resolved', async () => {
  const headers = { location: ['/x'], 'retry-after': ['5'], 'content-length': ['9'] }
  const redirect = await ask((request) =>
    request.emit('redirect', 307, 'POST', 'https://gw.example/x', headers),
  ).response

  assert.deepEqual(Object.fromEntries(redirect.headers), {
    location: 'https://gw.example/x',
    'retry-after': '5',
  })
})
