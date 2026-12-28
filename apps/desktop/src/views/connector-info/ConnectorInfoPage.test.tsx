import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { ConnectorInfoPage } from './ConnectorInfoPage'
import { mcpServerRowStatus, mcpServerStatusTone } from './mcpServerStatus'

import type { CustomMcpOAuthStatus } from '../../types/mcp-servers'

// Run with: cd apps/desktop && bun test src/views/connector-info/ConnectorInfoPage.test.tsx

/** The status pill of a browser sign-in MCP server: its dot's class and its text. */
function pill(oauthStatus?: CustomMcpOAuthStatus) {
  const server = { authType: 'oauth' as const, oauthStatus }
  const html = renderToStaticMarkup(
    <ConnectorInfoPage
      provider="mcp"
      providerLabel="MCP"
      connections={[
        {
          id: 'server-1',
          info: { name: 'docs-search', fields: [], externalUrl: null, externalLabel: '' },
          statusLabel: mcpServerRowStatus(server),
          statusTone: mcpServerStatusTone(server),
        },
      ]}
      selectedId={null}
      onSelect={() => undefined}
      onDisconnect={() => undefined}
    />,
  )
  const match = /<span class="h-1\.5 w-1\.5 rounded-full ([^"]+)"><\/span>([^<]+)</.exec(html)

  assert.ok(match)

  return { dot: match[1], text: match[2] }
}

test('an expired MCP sign-in waits for you, so its dot is attention', () => {
  assert.deepEqual(pill('expired'), { dot: 'bg-status-attention', text: 'Sign-in expired' })
})

test('a connected MCP server is green and one never signed in to is neutral', () => {
  assert.deepEqual(pill('connected'), {
    dot: 'bg-status-success',
    text: 'Connected · Only me',
  })
  assert.deepEqual(pill(), { dot: 'bg-line-control', text: 'Not signed in' })
})
