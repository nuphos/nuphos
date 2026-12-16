import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { CloudLogo } from '../../components/CloudLogo'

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

  test('renders bundled themed Robinhood brand mark assets', () => {
    const html = renderToStaticMarkup(<CloudLogo provider="robinhood" size={20} />)

    expect(html).toContain('/robinhood-dark.svg')
    expect(html).toContain('/robinhood-light.svg')
    expect(html).toContain('alt="Robinhood"')
  })
})
