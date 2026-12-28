import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  customMcpCallbackFailureReason,
  customMcpRegistrationToast,
  customMcpSignInFailureReason,
} from './customMcpSignInError.ts'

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

const CALLBACK = 'https://api.example.com/personal-credentials/custom-mcp/callback'

test('a refused registration names what the server answered and the URL to allow', () => {
  const reason = customMcpSignInFailureReason(
    sentinel({
      code: 'oauth_registration_failed',
      message: 'backend text',
      details: { httpStatus: 400, oauthError: 'invalid_redirect_uri', redirectUri: CALLBACK },
    }),
  )

  assert.match(reason ?? '', /sign-in client \(HTTP 400, invalid_redirect_uri\)\./)
  assert.ok(reason?.includes(`allow ${CALLBACK} and try again`))
})

test('a server without client registration names the URL to register', () => {
  const reason = customMcpSignInFailureReason(
    sentinel({
      code: 'oauth_client_id_required',
      message: 'backend text',
      details: { redirectUri: CALLBACK },
    }),
  )

  assert.ok(reason?.includes(`register ${CALLBACK} as its redirect URL`))
})

test('a backend that sends no redirect URL keeps its own registration message', () => {
  assert.equal(
    customMcpSignInFailureReason(
      sentinel({ code: 'oauth_registration_failed', message: 'backend text' }),
    ),
    'backend text',
  )
})

test('the toast for a refusal stays short and hands the redirect URL to its copy button', () => {
  for (const code of ['oauth_registration_failed', 'oauth_client_id_required']) {
    const shown = customMcpRegistrationToast(
      sentinel({
        code,
        message: 'backend text',
        details: { httpStatus: 400, oauthError: 'invalid_redirect_uri', redirectUri: CALLBACK },
      }),
    )

    assert.equal(shown?.redirectUri, CALLBACK)
    // A toast shows four lines; a longer description loses its end.
    assert.ok((shown?.description.length ?? Infinity) <= 160, shown?.description)
  }
  assert.equal(customMcpRegistrationToast(sentinel({ code: 'oauth_discovery_failed' })), undefined)
})

test('a refused callback says why, without repeating anything but an error code', () => {
  assert.equal(
    customMcpCallbackFailureReason('invalid_client'),
    'The server refused the Client ID or secret. Check them under Advanced.',
  )
  assert.equal(
    customMcpCallbackFailureReason('temporarily_unavailable'),
    'The server answered temporarily_unavailable.',
  )
  assert.equal(customMcpCallbackFailureReason('complete_failed'), undefined)
  assert.equal(customMcpCallbackFailureReason('Visit https://evil.example'), undefined)
})
