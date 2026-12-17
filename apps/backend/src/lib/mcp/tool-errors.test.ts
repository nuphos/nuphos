import { describe, expect, test } from 'bun:test'

import { classifyToolError, toolErrorResult } from './tool-errors'

describe('classifyToolError', () => {
  test('classifies network timeouts as retryable', () => {
    const result = classifyToolError(new Error('Fetch failed: timeout'))

    expect(result.code).toBe('TRANSIENT_NETWORK_ERROR')
    expect(result.isRetryable).toBe(true)
  })

  test('classifies rate limits as retryable', () => {
    const result = classifyToolError(new Error('HTTP 429: Rate limit exceeded'))

    expect(result.code).toBe('RATE_LIMITED')
    expect(result.isRetryable).toBe(true)
  })

  test('classifies not found as non-retryable', () => {
    const result = classifyToolError(new Error('Resource 404 not found'))

    expect(result.code).toBe('RESOURCE_NOT_FOUND')
    expect(result.isRetryable).toBe(false)
  })

  test('defaults to internal server error for unknown errors', () => {
    const result = classifyToolError(new Error('Something weird happened'))

    expect(result.code).toBe('INTERNAL_SERVER_ERROR')
    expect(result.isRetryable).toBe(false)
  })

  test('handles non-Error objects gracefully', () => {
    const result = classifyToolError('string error')

    expect(result.code).toBe('INTERNAL_SERVER_ERROR')
    expect(result.isRetryable).toBe(false)
  })

  test('handles undefined without throwing', () => {
    expect(classifyToolError(undefined).code).toBe('INTERNAL_SERVER_ERROR')
  })

  // AppError is classified structurally — lib/errors cannot be imported here
  // (it reaches @/config through lib/posthog), so these stand in for it.
  describe('structured errors win over message text', () => {
    test('an AppError 429 is rate limited even with an unrelated message', () => {
      const err = Object.assign(new Error('write failed'), {
        status: 429,
        code: 'rate_limited',
      })

      expect(classifyToolError(err).code).toBe('RATE_LIMITED')
      expect(classifyToolError(err).isRetryable).toBe(true)
    })

    test('a 503 stays retryable even though the message says invalid', () => {
      const err = Object.assign(new Error('invalid upstream response'), { status: 503 })

      expect(classifyToolError(err).code).toBe('TRANSIENT_NETWORK_ERROR')
      expect(classifyToolError(err).isRetryable).toBe(true)
    })

    test('a 400 is invalid arguments', () => {
      const err = Object.assign(new Error('boom'), { status: 400 })

      expect(classifyToolError(err).code).toBe('INVALID_ARGUMENTS')
      expect(classifyToolError(err).isRetryable).toBe(false)
    })

    test('a Node errno is a transient network error', () => {
      const err = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' })

      expect(classifyToolError(err).code).toBe('TRANSIENT_NETWORK_ERROR')
      expect(classifyToolError(err).isRetryable).toBe(true)
    })

    test('a runtime_offline code is transient', () => {
      const err = Object.assign(new Error('computer is offline'), { code: 'runtime_offline' })

      expect(classifyToolError(err).code).toBe('TRANSIENT_NETWORK_ERROR')
      expect(classifyToolError(err).isRetryable).toBe(true)
    })

    test('a validation_error code is invalid arguments', () => {
      const err = Object.assign(new Error('bad payload'), { code: 'validation_error' })

      expect(classifyToolError(err).code).toBe('INVALID_ARGUMENTS')
    })
  })

  test('a bare number in a message is not read as a status code', () => {
    // "session 4291" must not be mistaken for a 429.
    expect(classifyToolError(new Error('session 4291 expired')).code).toBe('INTERNAL_SERVER_ERROR')
  })

  test('every classification carries a generic message, never the original', () => {
    const secret = 'postgres://user:pw@10.0.0.5:5432/db'
    const result = classifyToolError(new Error(secret))

    expect(result.message).not.toContain(secret)
  })
})

describe('toolErrorResult', () => {
  test('shapes the error as an MCP tool result, not a JSON-RPC error', () => {
    const result = toolErrorResult(Object.assign(new Error('nope'), { status: 429 }))

    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({
      error: true,
      code: 'RATE_LIMITED',
      is_retryable: true,
    })
    const [block] = result.content

    expect(block?.type).toBe('text')
    expect(JSON.parse(block?.type === 'text' ? block.text : '')).toEqual(result.structuredContent)
  })
})
