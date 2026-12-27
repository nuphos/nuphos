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

test('output that only names a token header, or holds another whole one, is unchanged', () => {
  const other = `${HEADER}.eyJzdWIiOiJ4In0.${'a'.repeat(43)}`

  for (const output of [`starts with ${HEADER}`, `issued ${other}`, `issued ${other}\n`]) {
    const update = { sessionUpdate: 'tool_call_update', rawOutput: { output } }

    expect(parseRuntimeFrame(frame(update))).toEqual(JSON.parse(frame(update)))
  }
})
