import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

let normalizeAgentError: (message: unknown) => string

before(async () => {
  mock.module('../../../api.ts', { namedExports: { isNetworkError: () => false } })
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
