import { describe, expect, test } from 'bun:test'

import { errorTelemetryProperties } from './observability'
import { normalizeError, sanitizeProperties } from './observability-sanitize'

// Fictional key, placed across the point where a long message is cut.
const KEY = ['ghp', 'Zq7rT2mK9wX4pL8vB3nDZq7rT2mK9wX4pL8v'].join('_')
const long = new Error(`${'x '.repeat(490)} ${KEY} tail`)

describe('a long error message', () => {
  test('is masked before it is cut', () => {
    const written = JSON.stringify(sanitizeProperties(normalizeError(long)))

    expect(written).not.toContain('ghp_Zq')
  })
})

describe('error properties sent to a client', () => {
  test('are cut', () => {
    const props = errorTelemetryProperties(new Error('x '.repeat(500_000)))

    expect(String(props.error_message).length).toBeLessThan(1_100)
    expect(String(props.error_stack).length).toBeLessThan(4_100)
  })
})
