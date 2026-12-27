import assert from 'node:assert/strict'
import { test } from 'node:test'

import { authorizeUrl, devicePage, pastedSignInReady, timeLeft } from './runtimeLogin.ts'

const GOOGLE =
  'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2F&state=s'

test('each agent opens only its own sign-in page', () => {
  assert.equal(
    authorizeUrl('claude-code', 'https://claude.ai/oauth/authorize?x=1'),
    'https://claude.ai/oauth/authorize?x=1',
  )
  assert.equal(authorizeUrl('antigravity', GOOGLE), GOOGLE)
  assert.equal(authorizeUrl('claude-code', GOOGLE), undefined)
  assert.equal(authorizeUrl('antigravity', 'https://claude.ai/oauth/authorize'), undefined)
  assert.equal(authorizeUrl('antigravity', 'https://accounts.google.com/elsewhere'), undefined)
  assert.equal(authorizeUrl('codex', 'https://claude.ai/oauth/authorize'), undefined)
  assert.equal(authorizeUrl('grok', undefined), undefined)
})

test('a device code links to its own agent’s page only', () => {
  assert.equal(
    devicePage('codex', 'https://auth.openai.com/codex/device'),
    'https://auth.openai.com/codex/device',
  )
  assert.equal(
    devicePage('grok', 'https://accounts.x.ai/oauth2/device'),
    'https://accounts.x.ai/oauth2/device',
  )
  assert.equal(
    devicePage('copilot', 'https://github.com/login/device'),
    'https://github.com/login/device',
  )
  assert.equal(devicePage('copilot', 'https://example.com/login/device'), undefined)
  assert.equal(devicePage('grok', 'https://auth.openai.com/codex/device'), undefined)
  assert.equal(devicePage('codex', undefined), undefined)
})

test('Antigravity takes the loopback address the browser ended on; Claude takes its code', () => {
  assert.equal(
    pastedSignInReady('antigravity', ' http://127.0.0.1:41234/?state=s&code=4/abc '),
    true,
  )
  assert.equal(
    pastedSignInReady('antigravity', 'http://localhost:41234/?error=access_denied'),
    true,
  )
  assert.equal(pastedSignInReady('antigravity', '4/abc'), true)
  assert.equal(pastedSignInReady('antigravity', 'http://127.0.0.1:41234/'), false)
  assert.equal(pastedSignInReady('antigravity', 'https://example.com/?code=x'), false)
  assert.equal(pastedSignInReady('claude-code', 'abc#state'), true)
  assert.equal(pastedSignInReady('claude-code', '  '), false)
})

test('Antigravity supports the official CLI authorization page and callback', () => {
  const url = 'https://accounts.google.com/o/oauth2/auth?state=s'

  assert.equal(authorizeUrl('antigravity', url), url)
  assert.equal(
    pastedSignInReady(
      'antigravity',
      'https://antigravity.google/oauth-callback?code=4/abc&state=s',
    ),
    true,
  )
  assert.equal(
    pastedSignInReady('antigravity', 'https://antigravity.google.evil/oauth-callback?code=x'),
    false,
  )
})

test('a sign-in counts down to when it expires, then shows nothing', () => {
  const at = Date.parse('2026-01-01T00:15:00Z')

  assert.equal(timeLeft('2026-01-01T00:15:00Z', at - 900_000), '15:00')
  assert.equal(timeLeft('2026-01-01T00:15:00Z', at - 61_500), '1:02')
  assert.equal(timeLeft('2026-01-01T00:15:00Z', at - 500), '0:01')
  assert.equal(timeLeft('2026-01-01T00:15:00Z', at), null)
  assert.equal(timeLeft('2026-01-01T00:15:00Z', at + 5_000), null)
  assert.equal(timeLeft('not a date', at), null)
})
