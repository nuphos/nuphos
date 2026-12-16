import { describe, expect, test } from 'bun:test'

import { isRobinhoodConnectorEnabled, matchingPersonalConnectors } from './personalCredentials'

describe('Robinhood personal connector visibility', () => {
  test('is explicit opt-in via VITE_ROBINHOOD_MCP_ENABLED', () => {
    expect(isRobinhoodConnectorEnabled({})).toBe(false)
    expect(isRobinhoodConnectorEnabled({ VITE_ROBINHOOD_MCP_ENABLED: 'false' })).toBe(false)
    expect(isRobinhoodConnectorEnabled({ VITE_ROBINHOOD_MCP_ENABLED: 'true' })).toBe(true)
    expect(
      matchingPersonalConnectors(['robinhood'], false).some((c) => c.provider === 'robinhood'),
    ).toBe(false)
    expect(
      matchingPersonalConnectors(['robinhood'], true).some((c) => c.provider === 'robinhood'),
    ).toBe(true)
  })
})
