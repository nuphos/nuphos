import { createHmac } from 'node:crypto'

import { describe, expect, test } from 'bun:test'

import { verifyStandardWebhook } from './standard-webhooks'

const KEY = Buffer.from('meeting-test-key').toString('base64')
const SECRET = `whsec_${KEY}`

function sign(id: string, timestamp: string, body: string) {
  const digest = createHmac('sha256', Buffer.from(KEY, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64')

  return `v1,${digest}`
}

describe('verifyStandardWebhook', () => {
  const now = 1_800_000_000_000
  const timestamp = String(now / 1000)
  const body = '{"event":"transcript.data"}'

  test('accepts a delivery signed with the workspace secret', () => {
    const signature = `v1,bogus ${sign('msg_1', timestamp, body)}`

    expect(verifyStandardWebhook(SECRET, { id: 'msg_1', timestamp, signature }, body, now)).toBe(
      true,
    )
  })

  test('rejects a changed body, a stale timestamp and a missing header', () => {
    const signature = sign('msg_1', timestamp, body)

    expect(verifyStandardWebhook(SECRET, { id: 'msg_1', timestamp, signature }, '{}', now)).toBe(
      false,
    )
    expect(
      verifyStandardWebhook(SECRET, { id: 'msg_1', timestamp, signature }, body, now + 600_000),
    ).toBe(false)
    expect(verifyStandardWebhook(SECRET, { id: 'msg_1', timestamp }, body, now)).toBe(false)
  })

  test('rejects a timestamp that is not a number', () => {
    const signature = sign('msg_1', 'soon', body)

    expect(
      verifyStandardWebhook(SECRET, { id: 'msg_1', timestamp: 'soon', signature }, body, now),
    ).toBe(false)
  })
})
