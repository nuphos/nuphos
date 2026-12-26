import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { checkPasskeyRequest } from './passkey-request-check.ts'

const get = (origin: string, rpId?: string) =>
  checkPasskeyRequest(origin, { type: 'get', rpId, challenge: 'AQID' })

test('a page may ask for its own domain or a parent it belongs to', () => {
  assert.equal(get('https://login.example.com').rpId, 'login.example.com')
  assert.equal(get('https://login.example.com', 'example.com').rpId, 'example.com')
  assert.equal(get('https://a.example.co.uk:8443', 'example.co.uk').rpId, 'example.co.uk')
  assert.equal(get('http://localhost:3000').rpId, 'localhost')
})

test("another site's passkeys, public suffixes and insecure origins are refused", () => {
  for (const [origin, rpId] of [
    ['https://evil.test', 'example.com'],
    ['https://evilexample.com', 'example.com'],
    ['https://example.com', 'login.example.com'],
    ['https://a.example.co.uk', 'co.uk'],
    ['https://evil.github.io', 'github.io'],
    ['https://example.com', 'com'],
    ['http://example.com', 'example.com'],
    // eslint-disable-next-line sonarjs/no-hardcoded-ip -- an address is not a relying party
    ['https://192.168.1.1', '192.168.1.1'],
    ['null', 'example.com'],
  ])
    assert.throws(() => get(origin, rpId), { name: 'SecurityError' }, `${origin} ${rpId}`)
})

test('a malformed request is refused before it reaches native code', () => {
  for (const raw of [null, { type: 'get', challenge: 5 }, { type: 'create', challenge: 'AQID' }])
    assert.throws(() => checkPasskeyRequest('https://example.com', raw), { name: 'TypeError' })
})

test('values the native module cannot take are refused', () => {
  const user = { id: 'AQID', name: 'a', displayName: 'A' }

  for (const change of [
    { challenge: 'A' },
    { credentialIds: Array.from({ length: 257 }, () => 'AQID') },
    { user: { ...user, id: 'A'.repeat(87) } },
    { user: { ...user, name: '\ud800' } },
    { user: { ...user, displayName: 'a'.repeat(1025) } },
  ])
    assert.throws(
      () =>
        checkPasskeyRequest('https://example.com', {
          type: 'create',
          challenge: 'AQID',
          user,
          ...change,
        }),
      { name: 'TypeError' },
      JSON.stringify(change).slice(0, 60),
    )
})

test('helper binaries are never signed with a restricted entitlement', () => {
  const inherit = readFileSync(
    new URL('../../build/entitlements.mac.inherit.plist', import.meta.url),
    'utf8',
  )

  assert.doesNotMatch(inherit, /com\.apple\.(developer|application-identifier)/)
})
