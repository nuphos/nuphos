import { describe, expect, spyOn, test } from 'bun:test'

import { OpenAbRpcError, isUpstreamRateLimit } from '@/lib/claude-code-preview/acp-refusal-notice'
import { AppError } from '@/lib/errors'

import { traceAgentChatError } from './trace'

const throttled = [
  new OpenAbRpcError('Internal error: API Error: 429 Too Many Requests', -32603),
  new OpenAbRpcError('The model provider refused the request (status 429 Too Many Requests)'),
  new Error('wrapped', { cause: new Error('rate_limit_error: slow down') }),
  new Error('overloaded_error'),
  new OpenAbRpcError('Internal error: turn failed: 429: {"type":"GoUsageLimitError"}', -32603),
  new OpenAbRpcError(
    'Internal error: The model provider refused the request: 429: {"code":"insufficient_quota"}',
    -32603,
  ),
]
// Not the model provider's throttle: ours, another integration's, or an internal fault.
const faults = [
  new Error('disk full'),
  new AppError(429, 'rate_limited', 'Too many requests to this backend'),
  Object.assign(new Error('An API error occurred: ratelimited'), {
    code: 'slack_webapi_rate_limited',
  }),
  new Error('error: 429 items failed to import'),
]

describe('a turn throttled by its model provider', () => {
  test('is traced as a warning, while any other failure stays an error', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => null)
    const error = spyOn(console, 'error').mockImplementation(() => null)

    try {
      for (const failure of [...throttled, ...faults])
        traceAgentChatError('agent.example.failed', failure, undefined)

      expect(warn.mock.calls).toHaveLength(throttled.length)
      expect(error.mock.calls).toHaveLength(faults.length)
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  test('is told apart from other throttles', () => {
    expect(throttled.map(isUpstreamRateLimit)).toEqual(throttled.map(() => true))
    expect(faults.map(isUpstreamRateLimit)).toEqual(faults.map(() => false))
  })
})
