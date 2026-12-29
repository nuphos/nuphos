import { expect, test } from 'bun:test'

import { redactStreamedUpdates } from '@/lib/claude-code-preview/streamed-token-redaction'

import { redactTokenShapesSync } from './scan'
import { redactTokenShapesIn } from './scan-value'

// A fictional value, found by the name before it and not by a shape of its own.
const NAMED = 'a1B2'.repeat(10)

test.each([0, 1, 2, 3])('a named value is replaced at level %d', (times) => {
  const encoded = (value: string) => {
    let text = JSON.stringify({ SecretAccessKey: value })

    for (let i = 0; i < times; i++) text = JSON.stringify({ out: text })

    return text
  }
  const expected = encoded('[REDACTED:aws-secret]')

  expect(redactTokenShapesSync(encoded(NAMED))).toBe(expected)
  expect(redactTokenShapesIn({ out: encoded(NAMED) })).toEqual({ out: expected })
  let streamed = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') streamed += update.text
  })

  for (const text of encoded(NAMED)) live.deliver({ kind: 'text', text })
  live.flush()
  expect(streamed).toBe(expected)
})

test('a named value is replaced in each string of a value', () => {
  for (const gap of ['\t=\t', ' =\n', ':\r\n']) {
    const line = (value: string) => `aws_secret_access_key${gap}${value}`

    expect(redactTokenShapesIn({ out: [line(NAMED)] })).toEqual({
      out: [line('[REDACTED:aws-secret]')],
    })
  }
})

test.each(['SecretAccessKey', 'SessionToken', 'aws_secret_access_key', 'AWS_SESSION_TOKEN'])(
  'a value under the %s field is replaced',
  (name) => {
    const value = { result: [{ [name]: NAMED, Region: 'us-east-1' }] }

    expect(redactTokenShapesIn(value)).toEqual({
      result: [{ [name]: '[REDACTED:aws-secret]', Region: 'us-east-1' }],
    })
  },
)

test('other fields and short values are left as they are', () => {
  const value = { SessionToken: 'none', TokenId: NAMED, NextSessionToken: { id: NAMED } }

  expect(redactTokenShapesIn(value)).toBe(value)
})

test('in an encrypted team, ciphertext under a secret field is left as it is', () => {
  const value = { SessionToken: `e2e1.1.${'A'.repeat(59)}`, SecretAccessKey: NAMED }

  expect(redactTokenShapesIn(value, true)).toEqual({
    SessionToken: value.SessionToken,
    SecretAccessKey: '[REDACTED:aws-secret]',
  })
})

test('each value in a list under a secret field is replaced', () => {
  const sealed = `e2e1.1.${'A'.repeat(59)}`
  const value = { SecretAccessKey: [NAMED, [NAMED], sealed], Regions: ['us-east-1'] }

  expect(redactTokenShapesIn(value, true)).toEqual({
    SecretAccessKey: ['[REDACTED:aws-secret]', ['[REDACTED:aws-secret]'], sealed],
    Regions: ['us-east-1'],
  })
})

test('a key shape in a property name is replaced', () => {
  const key = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')

  expect(redactTokenShapesIn({ input: { [key]: 'ok' } })).toEqual({
    input: { '[REDACTED:github-token]': 'ok' },
  })
})
