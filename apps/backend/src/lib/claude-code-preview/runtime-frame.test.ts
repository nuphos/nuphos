import { expect, test } from 'bun:test'

import { signClaims } from './mcp-token'
import { parseRuntimeFrame } from './runtime-frame'

const HEADER = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'
const token = signClaims({ sub: 'user-1', own: 'user-1' })

const frame = (update: Record<string, unknown>) =>
  JSON.stringify({ method: 'session/update', params: { update } })

function shownOutput(output: string): unknown {
  const update = { sessionUpdate: 'tool_call_update', rawOutput: { output } }

  return parseRuntimeFrame(frame(update))
}

test('output that ends anywhere in a token is shown without it', () => {
  expect(token.startsWith(HEADER)).toBe(true)

  for (let cut = HEADER.length + 1; cut <= token.length; cut++)
    expect(shownOutput(`+ TOKEN=${token.slice(0, cut)}`)).toEqual(
      JSON.parse(
        frame({ sessionUpdate: 'tool_call_update', rawOutput: { output: '+ TOKEN=[redacted]' } }),
      ),
    )
})

test('streamed text that ends in a token stays as sent, for the scan across pieces', () => {
  const text = `the token is ${token.slice(0, -3)}`
  const data = frame({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

  expect(parseRuntimeFrame(data)).toEqual(JSON.parse(data))
})

test('live output that ends in a token stays as sent, and all other output of the frame does not', () => {
  const cut = `+ TOKEN=${token.slice(0, -3)}`
  const shown = '+ TOKEN=[redacted]'
  const update = (output: string) => ({
    sessionUpdate: 'tool_call_update',
    content: [{ type: 'content', content: { type: 'text', text: output } }],
    rawOutput: { output },
    _meta: { terminal_output: cut, terminal_output_delta: { data: cut }, note: output },
  })

  expect(parseRuntimeFrame(frame(update(cut)))).toEqual(JSON.parse(frame(update(shown))))
})

test.each<[string, (cut: string, whole: string) => unknown]>([
  ['beside its text', (data, whole) => ({ data, terminal_id: whole })],
  ['without text', (_, whole) => ({ note: whole })],
  ['with a list for its text', (_, whole) => ({ data: [whole] })],
  ['that is a list', (_, whole) => [whole]],
])('a whole token in live output %s is replaced, and its text stays as sent', (_name, output) => {
  const cut = token.slice(0, -3)

  for (const field of ['terminal_output', 'terminal_output_delta']) {
    const update = (whole: string) => ({
      sessionUpdate: 'tool_call_update',
      _meta: { [field]: output(cut, whole) },
    })

    expect(parseRuntimeFrame(frame(update(token)))).toEqual(JSON.parse(frame(update('[redacted]'))))
  }
})

test.each([['text'], [5], [null], [[]]])(
  'a frame with %p for its details is still read',
  (_meta) => {
    const update = (output: string) => ({
      sessionUpdate: 'tool_call_update',
      rawOutput: { output },
      _meta,
    })

    expect(parseRuntimeFrame(frame(update(token)))).toEqual(JSON.parse(frame(update('[redacted]'))))
  },
)

test('a frame with a token for its details is still read', () => {
  const update = (_meta: string) => ({ sessionUpdate: 'tool_call_update', _meta })

  expect(parseRuntimeFrame(frame(update(token)))).toEqual(JSON.parse(frame(update('[redacted]'))))
})

test('output that only names a token header, or holds another whole one, is unchanged', () => {
  const other = `${HEADER}.eyJzdWIiOiJ4In0.${'a'.repeat(43)}`

  for (const output of [`starts with ${HEADER}`, `issued ${other}`, `issued ${other}\n`]) {
    const update = { sessionUpdate: 'tool_call_update', rawOutput: { output } }

    expect(parseRuntimeFrame(frame(update))).toEqual(JSON.parse(frame(update)))
  }
})
