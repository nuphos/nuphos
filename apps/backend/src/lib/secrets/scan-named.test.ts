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
