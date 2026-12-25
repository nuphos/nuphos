import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

import { isNetworkError } from '../../../api/errors.ts'

let normalizeAgentError: (message: unknown) => string

before(async () => {
  mock.module('../../../api.ts', { namedExports: { isNetworkError } })
  mock.module('../../../i18n/index.ts', { namedExports: { t: (text: string) => text } })
  mock.module('../../../lib/frontendErrorReporter.ts', {
    namedExports: { reportFrontendError: () => {} },
  })
  mock.module('../../../lib/ownedAgentStreams.ts', {
    namedExports: { markOwnedAgentStream: () => {} },
  })
  ;({ normalizeAgentError } = await import('./stall.ts'))
})

test('error text still loses its diagnostic context tail', () => {
  assert.equal(normalizeAgentError('Boom\ncontext=phase=run streamId=s1'), 'Boom')
  assert.equal(normalizeAgentError(undefined), 'undefined')
})

test('error text strips OpenRouter workspace and key management URLs while keeping docs links', () => {
  const sanitized = normalizeAgentError(
    'Provider error. Visit https://openrouter.ai/workspaces/example-workspace/keys/0123456789abcdef. Docs: https://openrouter.ai/docs/limits',
  )

  assert.equal(
    sanitized,
    'Provider error. Visit https://openrouter.ai. Docs: https://openrouter.ai/docs/limits',
  )
  assert.equal(
    normalizeAgentError('See `https://openrouter.ai/keys/0123456789abcdef` for details'),
    'See `https://openrouter.ai` for details',
  )
  assert.equal(
    normalizeAgentError('Limit reached at https://chatgpt.com/settings/usage'),
    'Limit reached at https://chatgpt.com/settings/usage',
  )
})

test('Nuphos tools startup failures keep their reason instead of being rewritten as a lost connection', () => {
  for (const detail of [
    'Nuphos MCP request failed: ENOTFOUND (getaddrinfo backend.example)',
    'Nuphos MCP request failed: ECONNREFUSED (connect 127.0.0.1:7890)',
    'Nuphos MCP request failed: ECONNRESET (read)',
    'Nuphos MCP request failed: ETIMEDOUT (connect)',
  ]) {
    const message = `The Nuphos tools could not start: ${detail}. If this computer reaches the internet through a proxy or a TLS-inspecting gateway, give the runtime HTTPS_PROXY or NODE_EXTRA_CA_CERTS.`

    assert.equal(normalizeAgentError(message), message)
  }

  assert.equal(
    normalizeAgentError('TypeError: fetch failed'),
    'Lost connection to the agent. Your work is safe — try again.',
  )
  assert.equal(
    normalizeAgentError('getaddrinfo ENOTFOUND api.example'),
    'Lost connection to the agent. Your work is safe — try again.',
  )
})
