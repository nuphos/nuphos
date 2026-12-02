import { createHmac } from 'node:crypto'

import { describe, expect, test } from 'bun:test'

import {
  composioEventPayload,
  composioFilterView,
  emailAddress,
  parseComposioTriggerConfig,
  verifyComposioSignature,
} from './composio-triggers'

const NOW = 1_800_000_000_000
const ts = String(Math.floor(NOW / 1000))

function sign(secret: Buffer | string, id: string, timestamp: string, body: string) {
  return createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest('base64')
}

describe('verifyComposioSignature', () => {
  const body = '{"type":"composio.trigger.message"}'
  const base = { secret: 'shh', id: 'msg_1', timestamp: ts, body, now: NOW }

  test('accepts a signature made with the secret', () => {
    expect(
      verifyComposioSignature({ ...base, signature: `v1,${sign('shh', 'msg_1', ts, body)}` }),
    ).toBe('ok')
  })

  test('refuses another secret, another body and a missing header', () => {
    expect(
      verifyComposioSignature({ ...base, signature: `v1,${sign('other', 'msg_1', ts, body)}` }),
    ).toBe('invalid')
    expect(
      verifyComposioSignature({
        ...base,
        body: `${body} `,
        signature: `v1,${sign('shh', 'msg_1', ts, body)}`,
      }),
    ).toBe('invalid')
    expect(verifyComposioSignature({ ...base, signature: '' })).toBe('invalid')
    expect(verifyComposioSignature({ ...base, id: '', signature: 'v1,x' })).toBe('invalid')
  })

  test('refuses a delivery older than five minutes', () => {
    const old = String(Number(ts) - 301)

    expect(
      verifyComposioSignature({
        ...base,
        timestamp: old,
        signature: `v1,${sign('shh', 'msg_1', old, body)}`,
      }),
    ).toBe('stale')
  })

  test('accepts any of several signatures while a secret rotates', () => {
    const signature = `v1,${sign('old', 'msg_1', ts, body)} v1,${sign('shh', 'msg_1', ts, body)}`

    expect(verifyComposioSignature({ ...base, signature })).toBe('ok')
  })

  test('also tries a whsec_ secret base64-decoded', () => {
    const key = Buffer.from('raw-key-bytes')
    const secret = `whsec_${key.toString('base64')}`

    expect(
      verifyComposioSignature({ ...base, secret, signature: `v1,${sign(key, 'msg_1', ts, body)}` }),
    ).toBe('ok')
  })
})

describe('parseComposioTriggerConfig', () => {
  test('keeps known settings and trims text', () => {
    expect(
      parseComposioTriggerConfig('gmail.new_message', { query: ' from:boss ', labelIds: '' }),
    ).toEqual({ query: 'from:boss' })
    expect(
      parseComposioTriggerConfig('google-calendar.event_starting_soon', {
        minutesBeforeStart: 15,
      }),
    ).toEqual({ minutesBeforeStart: 15 })
    expect(parseComposioTriggerConfig('gmail.new_message', undefined)).toEqual({})
  })

  test('refuses unknown settings and out-of-range values', () => {
    expect(() => parseComposioTriggerConfig('gmail.new_message', { userId: 'other' })).toThrow(
      'not a setting',
    )
    expect(() =>
      parseComposioTriggerConfig('google-calendar.event_starting_soon', {
        minutesBeforeStart: 0,
      }),
    ).toThrow('whole number')
    expect(() =>
      parseComposioTriggerConfig('gmail.new_message', { query: 'x'.repeat(501) }),
    ).toThrow('at most')
    expect(() => parseComposioTriggerConfig('gmail.new_message', ['query'])).toThrow('object')
  })
})

describe('event payloads', () => {
  const mail = {
    message_id: 'm1',
    thread_id: 't1',
    sender: 'Boss <Boss@Example.com>',
    subject: 'Secret plans',
    message_text: 'body',
  }

  test('hand a Bot only the ids', () => {
    expect(composioEventPayload('gmail.new_message', mail)).toEqual({
      event: 'gmail.new_message',
      message_id: 'm1',
      thread_id: 't1',
    })
  })

  test('let filters test the sender without passing it on', () => {
    expect(composioFilterView('gmail.new_message', mail)).toEqual({
      event: 'gmail.new_message',
      message_id: 'm1',
      thread_id: 't1',
      sender_email: 'boss@example.com',
    })
  })

  test('read an address out of a display form', () => {
    expect(emailAddress('A <a@b.co>')).toBe('a@b.co')
    expect(emailAddress('a@b.co')).toBe('a@b.co')
    expect(emailAddress('not an address')).toBe('')
  })
})
