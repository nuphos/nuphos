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
  const msg = (id: string, from = '491'): WhatsAppText => ({ from, id, text: id })

  // Replays scripted batches, then aborts; records what each poll asked for.
  function run(
    batches: { messages: WhatsAppText[]; nextOffset?: string }[],
    over: Partial<Parameters<typeof pollLoop>[0]> = {},
  ) {
    const abort = new AbortController()
    const log: string[] = []
    const polledAt: (string | undefined)[] = []
    const result = pollLoop({
      client: {
        poll: async ({ offset }) => {
          polledAt.push(offset)
          const next = batches.shift()

          if (!next) {
            abort.abort()

            return { messages: [] }
          }

          return next
        },
      },
      progress: {},
      signal: abort.signal,
      onMessage: async (m) => {
        log.push(`admit ${m.id}`)
      },
      save: async (patch) => {
        log.push(`save ${JSON.stringify(patch)}`)
      },
      sleep: async () => {},
      random: () => 1,
      ...over,
    })

    return { result, log, polledAt, abort }
  }

  test('saves the offset only after the batch is admitted, and resumes from it', async () => {
    const { result, log, polledAt } = run(
      [
        { messages: [msg('a'), msg('b')], nextOffset: '2' },
        { messages: [msg('c')], nextOffset: '3' },
      ],
      { progress: { offset: '1', peer: '491' } },
    )

    expect(await result).toBe('stopped')
    expect(polledAt).toEqual(['1', '2', '3'])
    expect(log).toEqual([
      'admit a',
      'save {"lastMessageId":"a"}',
      'admit b',
      'save {"lastMessageId":"b"}',
      'save {"offset":"2"}',
      'admit c',
      'save {"lastMessageId":"c"}',
      'save {"offset":"3"}',
    ])
  })

  test('does not wait for a turn to finish before taking the next message', async () => {
    // onMessage resolves at admission, so a running turn never holds the queue.
    const { result, log } = run([{ messages: [msg('slow'), msg('next')], nextOffset: '9' }], {
      progress: { peer: '491' },
    })

    await result
    expect(log.filter((l) => l.startsWith('admit'))).toEqual(['admit slow', 'admit next'])
  })

  test('skips messages admitted before a restart when the batch is replayed', async () => {
    const { result, log } = run([{ messages: [msg('a'), msg('b'), msg('c')], nextOffset: '4' }], {
      progress: { offset: '1', lastMessageId: 'b', peer: '491' },
    })

    await result
    expect(log.filter((l) => l.startsWith('admit'))).toEqual(['admit c'])
  })

  test('answers only the first sender and drops the rest', async () => {
    const { result, log } = run([
      { messages: [msg('a', '491'), msg('b', '999'), msg('c', '491')], nextOffset: '4' },
    ])

    await result
    expect(log).toContain('save {"peer":"491"}')
    expect(log.filter((l) => l.startsWith('admit'))).toEqual(['admit a', 'admit c'])
  })

  test('does not save an offset for a batch it stopped halfway', async () => {
    const abort = new AbortController()
    const { result, log } = run([{ messages: [msg('a'), msg('b')], nextOffset: '3' }], {
      progress: { peer: '491' },
      signal: abort.signal,
      onMessage: async () => abort.abort(),
    })

    await result
    expect(log.some((l) => l.includes('offset'))).toBe(false)
  })

  test('backs off by failure, growing for outages, and polls again', async () => {
    const failures: WhatsAppFailure[] = ['conflict', 'rate_limited', 'unavailable', 'unavailable']
    const waits: number[] = []
    const abort = new AbortController()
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
      progress: {},
      signal: abort.signal,
      onMessage: async () => {},
      save: async () => {},
      sleep: async (ms) => {
        waits.push(ms)
      },
      random: () => 1,
    })

    expect(waits).toEqual([30_000, 60_000, 5_000, 10_000])
  })

  test('a storage failure is waited out, not treated as a revoked key', async () => {
    const { result } = run([{ messages: [msg('a')], nextOffset: '2' }, { messages: [] }], {
      progress: { peer: '491' },
      save: async (patch) => {
        if (patch.offset) throw new Error('mongo down')
      },
    })

    expect(await result).toBe('stopped')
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
      progress: {},
      signal: new AbortController().signal,
      onMessage: async () => {},
      save: async () => {},
      sleep: async () => {},
    })

    expect(outcome).toBe('invalid_token')
    expect(polls).toBe(1)
  })
})
