import { describe, expect, test } from 'bun:test'

import { classifyToolError, toolErrorResult } from './tool-errors'

const INTERNAL = 'INTERNAL_SERVER_ERROR'
const TRANSIENT = 'TRANSIENT_NETWORK_ERROR'
const RATE_LIMITED = 'RATE_LIMITED'
const NOT_FOUND = 'RESOURCE_NOT_FOUND'
const INVALID = 'INVALID_ARGUMENTS'

describe('classifyToolError', () => {
  test('defaults to internal server error for unknown errors', () => {
    const result = classifyToolError(new Error('Something weird happened'))

    expect(result.code).toBe(INTERNAL)
    expect(result.isRetryable).toBe(false)
  })

  test('handles non-Error objects gracefully', () => {
    const result = classifyToolError('string error')

    expect(result.code).toBe(INTERNAL)
    expect(result.isRetryable).toBe(false)
  })

  test('handles undefined without throwing', () => {
    expect(classifyToolError(undefined).code).toBe(INTERNAL)
  })

  // AppError is classified structurally — lib/errors cannot be imported here
  // (it reaches @/config through lib/posthog), so these stand in for it.
  describe('structured signals', () => {
    test('a 429 is rate limited and retryable', () => {
      const err = Object.assign(new Error('Slow down'), { status: 429, code: 'rate_limited' })

      expect(classifyToolError(err)).toMatchObject({ code: RATE_LIMITED, isRetryable: true })
    })

    test('a 503 is transient and retryable', () => {
      const err = Object.assign(new Error('unavailable'), { status: 503 })

      expect(classifyToolError(err)).toMatchObject({ code: TRANSIENT, isRetryable: true })
    })

    test('a 404 is not found and terminal', () => {
      const err = Object.assign(new Error('gone'), { status: 404 })

      expect(classifyToolError(err)).toMatchObject({ code: NOT_FOUND, isRetryable: false })
    })

    test('a 400 is invalid arguments and terminal', () => {
      const err = Object.assign(new Error('bad payload'), { status: 400 })

      expect(classifyToolError(err)).toMatchObject({ code: INVALID, isRetryable: false })
    })

    test('a Node errno is a transient network error', () => {
      const err = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' })

      expect(classifyToolError(err)).toMatchObject({ code: TRANSIENT, isRetryable: true })
    })

    test('a runtime_offline code is transient even on its 409 status', () => {
      // 409 is not mapped by status alone, so the structured code refines it.
      const err = Object.assign(new Error('computer disconnected'), {
        status: 409,
        code: 'runtime_offline',
      })

      expect(classifyToolError(err)).toMatchObject({ code: TRANSIENT, isRetryable: true })
    })

    test('a 409 with no recognised code is terminal', () => {
      const err = Object.assign(new Error('import busy'), { status: 409, code: 'import_busy' })

      expect(classifyToolError(err)).toMatchObject({ code: INTERNAL, isRetryable: false })
    })
  })

  // A 401 whose code or message says "invalid" is the caller's auth, not a
  // malformed call, so it must never come back as INVALID_ARGUMENTS.
  describe('auth failures are terminal, never bad arguments', () => {
    test('401 unauthorized with an "Invalid ..." message', () => {
      const err = Object.assign(new Error('Invalid or expired token'), {
        status: 401,
        code: 'unauthorized',
      })

      expect(classifyToolError(err)).toMatchObject({ code: INTERNAL, isRetryable: false })
    })

    test('401 invalid_identity is not INVALID_ARGUMENTS', () => {
      const err = Object.assign(new Error('Invalid provider token'), {
        status: 401,
        code: 'invalid_identity',
      })

      expect(classifyToolError(err).code).not.toBe(INVALID)
      expect(classifyToolError(err)).toMatchObject({ code: INTERNAL, isRetryable: false })
    })

    test('401 invalid_join_token is not INVALID_ARGUMENTS', () => {
      const err = Object.assign(new Error('Invalid join token'), {
        status: 401,
        code: 'invalid_join_token',
      })

      expect(classifyToolError(err).code).not.toBe(INVALID)
    })

    test('403 forbidden is terminal', () => {
      const err = Object.assign(new Error('You need reply access'), {
        status: 403,
        code: 'forbidden',
      })

      expect(classifyToolError(err)).toMatchObject({ code: INTERNAL, isRetryable: false })
    })
  })

  // The message is never parsed: text matching misread real auth failures and
  // could not be kept correct, and no backend throw depends on it.
  describe('message text is never parsed', () => {
    test('a message-only "429" stays internal', () => {
      expect(classifyToolError(new Error('HTTP 429: Rate limit exceeded')).code).toBe(INTERNAL)
    })

    test('a message-only timeout stays internal', () => {
      expect(classifyToolError(new Error('Fetch failed: timeout')).code).toBe(INTERNAL)
    })

    test('a 500 mentioning network or timeout is not retryable', () => {
      const err = Object.assign(new Error('upstream network timeout'), { status: 500 })

      expect(classifyToolError(err)).toMatchObject({ code: INTERNAL, isRetryable: false })
    })

    test('a bare number in a message is not read as a status code', () => {
      expect(classifyToolError(new Error('session 4291 expired')).code).toBe(INTERNAL)
    })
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
      code: RATE_LIMITED,
      is_retryable: true,
    })
    const [block] = result.content

    expect(block?.type).toBe('text')
    expect(JSON.parse(block?.type === 'text' ? block.text : '')).toEqual(result.structuredContent)
  })
})
