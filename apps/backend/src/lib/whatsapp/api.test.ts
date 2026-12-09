import { afterEach, describe, expect, test } from 'bun:test'

import { createWhatsAppClient, splitText, WhatsAppError } from './api'

import type { WhatsAppFailure } from './api'
import { pollLoop } from './poller'

import type { WhatsAppText } from './api'

const KEY = 'test-api-key-not-real'

type Seen = { method: string; path: string; auth: string | null; body: string }
let server: ReturnType<typeof Bun.serve> | null = null
let seen: Seen[] = []

// A fake agent API: each request is answered by the next scripted response.
function serve(replies: (Response | (() => Response))[]) {
  seen = []
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)

      seen.push({
        method: req.method,
        path: url.pathname + url.search,
        auth: req.headers.get('authorization'),
        body: await req.text(),
      })
      const next = replies.shift()

      return typeof next === 'function' ? next() : (next ?? new Response(null, { status: 204 }))
    },
  })

  return { baseUrl: `http://localhost:${server.port}` }
}

afterEach(() => {
  void server?.stop(true)
  server = null
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const update = (from: string, id: string, body: string) => ({
  entry: [
    { id: 'a', changes: [{ value: { messages: [{ from, id, type: 'text', text: { body } }] } }] },
  ],
})

describe('poll', () => {
  test('sends the key as a bearer token and passes offset, limit and timeout', async () => {
    const { baseUrl } = serve([new Response(null, { status: 204 })])
    const result = await createWhatsAppClient({ token: KEY, baseUrl }).poll({ offset: '41' })

    expect(result).toEqual({ messages: [] })
    expect(seen[0]?.auth).toBe(`Bearer ${KEY}`)
    expect(seen[0]?.path).toBe('/updates?limit=100&timeout=25&offset=41')
    expect(seen[0]?.path).not.toContain(KEY)
  })

  test('returns text messages and the next offset, and drops everything else', async () => {
    const body = update('491', 'm1', 'hello')

    body.entry[0]!.changes[0]!.value.messages.push(
      { from: '491', id: 'm2', type: 'image' } as never,
      { from: '491', id: 'm3', type: 'text', text: { body: '  ' } } as never,
    )
    const { baseUrl } = serve([json({ ...body, next_offset: 42 })])
    const result = await createWhatsAppClient({ token: KEY, baseUrl }).poll({})

    expect(result).toEqual({
      messages: [{ from: '491', id: 'm1', text: 'hello' }],
      nextOffset: '42',
    })
  })

  test.each<[number, object, WhatsAppFailure]>([
    [401, {}, 'invalid_token'],
    [400, { error: { code: 100 } }, 'invalid_token'],
    [403, { error: { code: 190 } }, 'invalid_token'],
    [409, {}, 'conflict'],
    [400, { error: { code: 1752041 } }, 'conflict'],
    [429, {}, 'rate_limited'],
    [503, {}, 'unavailable'],
  ])('status %p %p is %p', async (status, body, failure) => {
    const { baseUrl } = serve([json(body, status)])
    const err = await createWhatsAppClient({ token: KEY, baseUrl })
      .poll({})
      .catch((e: unknown) => e)

    expect(err).toBeInstanceOf(WhatsAppError)
    expect((err as WhatsAppError).failure).toBe(failure)
    expect((err as Error).message).not.toContain(KEY)
  })

  test('a network failure is unavailable and never echoes the key', async () => {
    const client = createWhatsAppClient({
      token: KEY,
      baseUrl: 'http://localhost:1',
      fetch: (() => Promise.reject(new Error(`connect failed for ${KEY}`))) as never,
    })
    const err = (await client.poll({}).catch((e: unknown) => e)) as WhatsAppError

    expect(err.failure).toBe('unavailable')
    expect(err.message).not.toContain(KEY)
  })
})

describe('sendText', () => {
  test('posts the text to the recipient', async () => {
    const { baseUrl } = serve([json({})])

    await createWhatsAppClient({ token: KEY, baseUrl }).sendText('491', 'hi')

    expect(seen[0]?.method).toBe('POST')
    expect(seen[0]?.path).toBe('/messages')
    expect(JSON.parse(seen[0]!.body)).toEqual({ to: '491', type: 'text', text: { body: 'hi' } })
  })

  test('splits text at the 4096 character limit', () => {
    expect(splitText('a'.repeat(4096))).toHaveLength(1)
    expect(splitText('a'.repeat(4097)).map((c) => c.length)).toEqual([4096, 1])
  })

  test('waits for the next minute after 12 sends instead of sending a 13th', async () => {
    const { baseUrl } = serve(Array.from({ length: 13 }, () => json({})))
    let clock = 0
    const sleeps: number[] = []
    const client = createWhatsAppClient({
      token: KEY,
      baseUrl,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
    })

    for (let i = 0; i < 13; i++) {
      clock += 1000
      await client.sendText('491', `m${i}`)
    }

    expect(sleeps).toEqual([48_000]) // First send at 1s frees its slot at 61s; the 13th lands at 13s.
    expect(seen).toHaveLength(13)
  })

  test('a refused send surfaces as an error', async () => {
    const { baseUrl } = serve([json({ error: { code: 131005 } }, 403)])
    const err = await createWhatsAppClient({ token: KEY, baseUrl })
      .sendText('491', 'hi')
      .catch((e: unknown) => e)

    expect((err as WhatsAppError).failure).toBe('unavailable')
  })
})

describe('pollLoop', () => {
  const msg = (id: string): WhatsAppText => ({ from: '491', id, text: id })

  test('hands over messages in order and saves each offset', async () => {
    const abort = new AbortController()
    const polls = [
      { messages: [msg('a'), msg('b')], nextOffset: '2' },
      { messages: [], nextOffset: undefined },
      { messages: [msg('c')], nextOffset: '3' },
    ]
    const offsets: (string | undefined)[] = []
    const handled: string[] = []
    const saved: string[] = []
    const outcome = await pollLoop({
      client: {
        poll: async ({ offset }) => {
          offsets.push(offset)
          const next = polls.shift()

          if (!next) {
            abort.abort()

            return { messages: [] }
          }

          return next
        },
      },
      offset: '1',
      signal: abort.signal,
      onMessage: async (m) => {
        handled.push(m.id)
      },
      saveOffset: async (o) => {
        saved.push(o)
      },
    })

    expect(outcome).toBe('stopped')
    expect(offsets).toEqual(['1', '2', '2', '3'])
    expect(saved).toEqual(['2', '3'])
    await Promise.resolve()
    expect(handled).toEqual(['a', 'b', 'c'])
  })

  test('keeps polling while a turn is still running', async () => {
    const abort = new AbortController()
    let release: () => void = () => {}
    let polls = 0
    const done: string[] = []

    await pollLoop({
      client: {
        poll: async () => {
          polls += 1
          if (polls === 3) abort.abort()

          return polls === 1
            ? { messages: [msg('slow'), msg('next')], nextOffset: '9' }
            : { messages: [] }
        },
      },
      signal: abort.signal,
      onMessage: async (m) => {
        if (m.id === 'slow')
          await new Promise<void>((r) => {
            release = r
          })
        done.push(m.id)
      },
      saveOffset: async () => {},
    })

    expect(polls).toBe(3)
    expect(done).toEqual([])
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(done).toEqual(['slow', 'next'])
  })

  test('backs off by failure and polls again', async () => {
    const abort = new AbortController()
    const failures = ['conflict', 'rate_limited', 'unavailable'] as const
    const waits: number[] = []
    let i = 0

    await pollLoop({
      client: {
        poll: async () => {
          const failure = failures[i++]

          if (!failure) {
            abort.abort()

            return { messages: [] }
          }
          throw new WhatsAppError(failure)
        },
      },
      signal: abort.signal,
      onMessage: async () => {},
      saveOffset: async () => {},
      sleep: async (ms) => {
        waits.push(ms)
      },
    })

    expect(waits).toEqual([30_000, 60_000, 5_000])
  })

  test('stops for good when the key is revoked', async () => {
    let polls = 0
    const outcome = await pollLoop({
      client: {
        poll: async () => {
          polls += 1
          throw new WhatsAppError('invalid_token', 401)
        },
      },
      signal: new AbortController().signal,
      onMessage: async () => {},
      saveOffset: async () => {},
      sleep: async () => {},
    })

    expect(outcome).toBe('invalid_token')
    expect(polls).toBe(1)
  })
})
