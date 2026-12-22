import assert from 'node:assert/strict'
import { test } from 'node:test'

import { customMcpSignInFailureReason } from './customMcpSignInError.ts'

const sentinel = (payload: Record<string, unknown>) =>
  new Error(`__ATLAS_API_ERROR__${JSON.stringify(payload)}`)

test('a server without OAuth metadata points to Static headers', () => {
  assert.equal(
    customMcpSignInFailureReason(
      sentinel({ code: 'oauth_metadata_not_found', message: 'backend text' }),
    ),
    "This server doesn't offer browser sign-in. Edit the connector and switch it to Static headers with an API token.",
  )
})

test('other backend errors pass their message through', () => {
  assert.equal(
    customMcpSignInFailureReason(
      sentinel({
        code: 'oauth_discovery_failed',
        message:
          'Could not discover OAuth 2.1 authorization metadata for this MCP server. Tried: x',
      }),
    ),
    'Could not discover OAuth 2.1 authorization metadata for this MCP server. Tried: x',
  )
})

test('transport failures stay behind the generic message', () => {
  assert.equal(customMcpSignInFailureReason(new TypeError('fetch failed')), undefined)
})
