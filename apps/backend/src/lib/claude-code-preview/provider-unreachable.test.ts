import { expect, test } from 'bun:test'

import { OpenAbRpcError } from './openab-acp-errors'
import { PROVIDER_UNREACHABLE_MESSAGE } from './plain-failure'
import { classifyPreviewInterruption } from './preview-transcript'

import { formatAgentStreamError } from '@/routes/agent/errors'

/** claude-agent-acp when Claude Code cannot reach its API, as logged on 2026-11-17. */
const unreachable = (code: string) =>
  new OpenAbRpcError(
    `**Internal Error** (code: -32603)\nInternal error: API Error: Unable to connect to API (${code})\n> {"errorKind":"server_error"}`,
    -32603,
    { code: -32603, message: `Internal error: API Error: Unable to connect to API (${code})` },
  )

test('a computer that cannot reach the model API is one plain sentence, live and stored alike', () => {
  for (const code of ['EPROTO', 'ECONNRESET', 'ETIMEDOUT']) {
    expect(formatAgentStreamError(unreachable(code))).toBe(PROVIDER_UNREACHABLE_MESSAGE)
    expect(classifyPreviewInterruption(unreachable(code), false).message).toBe(
      PROVIDER_UNREACHABLE_MESSAGE,
    )
  }
})

test('the network error code never reaches the user', () => {
  expect(formatAgentStreamError(unreachable('EPROTO'))).not.toContain('EPROTO')
})

test('OpenCode’s own words for a reset connection are the same sentence', () => {
  const said =
    'Internal error: Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()'
  const error = new OpenAbRpcError(
    `**Internal Error** (code: -32603)\n${said}\n> {"errorName":"APIError","service":"session"}`,
    -32603,
    { code: -32603, message: said },
  )

  expect(formatAgentStreamError(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
  expect(classifyPreviewInterruption(error, false).message).toBe(PROVIDER_UNREACHABLE_MESSAGE)
})

test('a refused connection is the same sentence, in Claude Code’s current words and older ones', () => {
  // claude-agent-acp 0.74.0 with nothing listening at ANTHROPIC_BASE_URL.
  const said =
    'Internal error: API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'
  const current = new OpenAbRpcError(
    `**Internal Error** (code: -32603)\n${said}\n> {"errorKind":"server_error"}`,
    -32603,
    { code: -32603, message: said },
  )

  for (const error of [current, unreachable('ECONNREFUSED')]) {
    expect(formatAgentStreamError(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
    expect(classifyPreviewInterruption(error, false).message).toBe(PROVIDER_UNREACHABLE_MESSAGE)
  }
})

test('Codex timing out on ChatGPT is the network, not an agent that did not answer', () => {
  const error = new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error\n> workspace routing discovery timed out',
    -32603,
  )

  expect(formatAgentStreamError(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
  expect(classifyPreviewInterruption(error, false)).toEqual({
    reason: 'error',
    message: PROVIDER_UNREACHABLE_MESSAGE,
  })
})

test('DeepSeek Harness failing to reach its API is the same sentence', () => {
  // dsh 0.2.2-rc.1 wraps a failed request in this text, and dsh-acp prefixes `turn failed: `.
  const said = 'Internal error: turn failed: DeepSeek Messages transport failed'
  const error = new OpenAbRpcError(`**Internal Error** (code: -32603)\n${said}`, -32603, {
    code: -32603,
    message: said,
  })

  expect(formatAgentStreamError(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
  expect(classifyPreviewInterruption(error, false).message).toBe(PROVIDER_UNREACHABLE_MESSAGE)
})
