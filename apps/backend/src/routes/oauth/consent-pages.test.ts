import { describe, expect, test } from 'bun:test'

import { consentPage, mfaPage, oneClickConsentPage, redirectNotice } from './consent-pages'

describe('redirectNotice', () => {
  test('names a known client host without a warning', () => {
    const html = redirectNotice('https://claude.ai/api/mcp/auth_callback')

    expect(html).toContain('claude.ai')
    expect(html).not.toContain('Unverified')
  })

  test('flags any other host as unverified', () => {
    const html = redirectNotice('https://claude.ai.example.net/cb')

    expect(html).toContain('claude.ai.example.net')
    expect(html).toContain('Unverified app')
  })

  test('describes loopback redirects as this computer', () => {
    expect(redirectNotice('http://127.0.0.1:8123/cb')).toContain('this computer')
  })
})

describe('consent pages', () => {
  const params = {
    clientId: 'client',
    redirectUri: 'http://127.0.0.1:8123/cb',
    state: 'state',
    scope: 'mcp',
    codeChallenge: 'challenge',
    resource: 'https://api.example.com/mcp',
  }
  const opts = { clientName: 'Claude Code' }

  test.each([
    ['email sign-in', consentPage(params, opts)],
    ['two-factor', mfaPage(params, { ...opts, mfaToken: 'token' })],
    [
      'signed-in',
      oneClickConsentPage(params, { ...opts, email: 'ada@example.com', consentToken: 'token' }),
    ],
  ])('says what the %s page authorizes', (_name, html) => {
    expect(html).toContain(
      "This app can answer questions and approve actions for you, start Tasks that don't ask before acting, and turn on Full Access for existing Tasks and Bots.",
    )
  })
})
