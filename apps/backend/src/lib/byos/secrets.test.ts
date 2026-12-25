import { afterEach, describe, expect, test } from 'bun:test'

import {
  decryptGoogleOAuthClientSecret,
  decryptLinearSecret,
  encryptGoogleOAuthClientSecret,
  encryptLinearSecret,
} from './secrets'

const KEY = '11'.repeat(32)
const PREV_KEY = '22'.repeat(32)
const ORIGINAL_KEY = process.env.LINEAR_TOKEN_ENCRYPTION_KEY
const ORIGINAL_PREV = process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY
  else process.env.LINEAR_TOKEN_ENCRYPTION_KEY = ORIGINAL_KEY

  if (ORIGINAL_PREV === undefined) delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS
  else process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS = ORIGINAL_PREV
})

describe('googleOAuthClient sealer', () => {
  test('reports Google OAuth client secret rather than Linear credentials when key is missing', () => {
    delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY

    let thrown: unknown

    try {
      encryptGoogleOAuthClientSecret('GOCSPX-secret')
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      status: 503,
      code: 'credential_key_unavailable',
    })
    const message = (thrown as Error).message

    expect(message).toContain('Google OAuth client secret')
    expect(message).not.toContain('Linear credentials')
  })

  test('stays compatible with existing envelopes sealed by encryptLinearSecret', () => {
    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = KEY
    const legacy = encryptLinearSecret('GOCSPX-existing')

    expect(decryptGoogleOAuthClientSecret(legacy)).toBe('GOCSPX-existing')

    const fresh = encryptGoogleOAuthClientSecret('GOCSPX-fresh')

    expect(decryptLinearSecret(fresh)).toBe('GOCSPX-fresh')
    expect(decryptGoogleOAuthClientSecret(fresh)).toBe('GOCSPX-fresh')
  })

  test('names Team settings in recovery hint on key mismatch', () => {
    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = KEY
    const envelope = encryptGoogleOAuthClientSecret('GOCSPX-secret')

    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = PREV_KEY

    let thrown: unknown

    try {
      decryptGoogleOAuthClientSecret(envelope)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      status: 422,
      code: 'credential_key_mismatch',
    })
    const message = (thrown as Error).message

    expect(message).toContain('Google OAuth client secret')
    expect(message).toContain('Re-enter the Google OAuth client in Team settings.')
    expect(message).not.toContain('Linear')
  })
})
