import { describe, expect, test } from 'bun:test'

import { AgentTraceSpan } from './tracing/spans'

// Fictional values.
const HOMES = [
  '/Users/ada.lovelace/project/a.ts',
  '/home/ada/project/a.ts',
  String.raw`C:\Users\Ada Lovelace\project\a.ts`,
  String.raw`C:\\Users\\ada\\project\\a.ts`,
  'C:/Users/ada/project/a.ts',
]
const EMAIL = 'ada+work@example.co.uk'
const KEY = ['ghp', 'Zq7rT2mK9wX4pL8vB3nDZq7rT2mK9wX4pL8v'].join('_')

function traced(write: (span: AgentTraceSpan) => void): string {
  const written: unknown[] = []
  const otel = {
    recordException: (error: Error) =>
      written.push('exception', error.name, error.message, error.stack),
    setStatus: (status: unknown) => written.push(status),
    addEvent: (name: string, attrs: unknown) => written.push(name, attrs),
    setAttributes: (attrs: unknown) => written.push(attrs),
  }
  const mongo = { record: () => 0 }

  write(new AgentTraceSpan(mongo as never, otel as never, undefined))

  return JSON.stringify(written)
}

const message = `spawn failed for ${EMAIL} with ${KEY}: ${HOMES.join(' and ')}`

describe('text written to a trace', () => {
  test.each([
    ['an Error', new Error(message)],
    ['a thrown string', message],
  ])('has no home directory, address or key from %s', (_kind, error) => {
    const written = traced((span) => span.log({ error }))

    expect(written).toContain('spawn failed for [email] with [REDACTED')
    expect(written).toContain('/Users/[user]/project/a.ts')
    expect(written).toContain('/home/[user]/project/a.ts')
    for (const private_ of ['ada', 'Ada', 'Lovelace', KEY]) expect(written).not.toContain(private_)
  })

  test('has none of them in metadata or a named event', () => {
    const written = traced((span) => {
      span.log({ metadata: { error_message: message, seen: [message] } })
      span.event('agent.chat.failed', { cause_message: message })
    })

    for (const private_ of ['ada', 'Ada', 'Lovelace', KEY]) expect(written).not.toContain(private_)
  })

  test('has none of them in an input or output preview', () => {
    const written = traced((span) => span.log({ input: { message }, output: message }))

    for (const private_ of ['ada', 'Ada', 'Lovelace', KEY]) expect(written).not.toContain(private_)
  })

  // Padded so that the preview limit, or the attribute limit, falls inside the address.
  test.each([
    ['an attribute', 990, (note: string) => ({ metadata: { note } })],
    ['a preview', 1_990, (output: string) => ({ output })],
  ])('has no part of an address cut off at the end of %s', (_kind, padding, event) => {
    const text = `${'x '.repeat(padding / 2)}${EMAIL}`

    expect(traced((span) => span.log(event(text)))).not.toContain('ada+')
  })

  test('has none of them in an error name', () => {
    const error = new Error('boom')

    error.name = `Failure for ${EMAIL}`

    expect(traced((span) => span.log({ error }))).not.toContain('ada')
  })

  test.each([
    ['undefined', undefined],
    ['an object', { reason: 'closed' }],
  ])('still records an Error whose message is %s', (_kind, value) => {
    const error = Object.assign(new Error('boom'), { message: value })

    expect(traced((span) => span.log({ error }))).toContain('exception')
  })

  test('keeps what only looks like an address or a home', () => {
    const plain = 'bun@1.2.3 failed on POST /api/teams/1/users/2 at /app/src/home.ts'

    const requestId = 'MzRfRzBqeVhZk9kT2pQb3VhY2hHc3l4bmJ0d0RrQ2s9'

    expect(traced((span) => span.event('x', { note: plain }))).toContain(plain)
    expect(traced((span) => span.event('x', { request_id: requestId }))).toContain(requestId)
  })
})
