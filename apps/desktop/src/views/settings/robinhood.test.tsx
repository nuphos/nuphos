import { describe, expect, test } from 'bun:test'

import { isRobinhoodConnectorEnabled, matchingPersonalConnectors } from './personalCredentials'

describe('Robinhood personal connector visibility', () => {
  test('respects feature flag and local dev builds', () => {
    expect(isRobinhoodConnectorEnabled({ DEV: false })).toBe(false)
    expect(isRobinhoodConnectorEnabled({ DEV: true })).toBe(true)
    expect(isRobinhoodConnectorEnabled({ DEV: false, VITE_ROBINHOOD_MCP_ENABLED: 'true' })).toBe(
      true,
    )
    expect(
      matchingPersonalConnectors(['robinhood'], false).some((c) => c.provider === 'robinhood'),
    ).toBe(false)
    expect(
      matchingPersonalConnectors(['robinhood'], true).some((c) => c.provider === 'robinhood'),
    ).toBe(true)
  })
})
