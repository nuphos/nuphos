import { describe, expect, test } from 'bun:test'

import { useOauthStore } from '@/lib/test/doubles/oauth-store'

const CLIENT = {
  _id: 'client-1',
  clientName: 'Claude Code',
  redirectUris: ['https://client.example/cb'],
  scope: 'mcp',
  createdAt: new Date(),
}

useOauthStore({
  getClient: async (clientId) => (clientId === CLIENT._id ? (CLIENT as never) : null),
})

const { validateAuthorize } = await import('./authorize-validate')

const input = (overrides: Record<string, unknown> = {}) => ({
  responseType: 'code',
  clientId: CLIENT._id,
  redirectUri: CLIENT.redirectUris[0]!,
  state: 'state-1',
  scope: 'mcp',
  codeChallenge: 'a'.repeat(43),
  codeChallengeMethod: 'S256',
  resource: '',
  ...overrides,
})

describe('authorize scope and team validation', () => {
  test('defaults a missing scope to mcp and accepts decisions alone or with mcp', async () => {
    const missing = await validateAuthorize(input({ scope: '   ' }))
    const decisions = await validateAuthorize(input({ scope: 'decisions' }))
    const both = await validateAuthorize(input({ scope: 'decisions mcp decisions' }))

    expect(missing).toMatchObject({ ok: true, params: { scope: 'mcp' } })
    expect(decisions).toMatchObject({ ok: true, params: { scope: 'decisions' } })
    expect(both).toMatchObject({ ok: true, params: { scope: 'mcp decisions' } })
  })

  test('refuses an unsupported scope with invalid_scope', async () => {
    const result = await validateAuthorize(input({ scope: 'mcp admin' }))

    expect(result).toMatchObject({
      ok: false,
      safe: true,
      error: 'invalid_scope',
    })
    expect(result.ok ? '' : result.description).toContain('decisions')
  })

  test('normalizes requested team ids from repeated fields or a string', async () => {
    const repeated = await validateAuthorize(input({ teamIds: ['team-a', 'team-b', 'team-a'] }))
    const separated = await validateAuthorize(input({ teamIds: 'team-a, team-b team-c' }))

    expect(repeated).toMatchObject({
      ok: true,
      params: { teamIds: ['team-a', 'team-b'] },
    })
    expect(separated).toMatchObject({
      ok: true,
      params: { teamIds: ['team-a', 'team-b', 'team-c'] },
    })
    expect(
      (await validateAuthorize(input({ teamIds: [] }))) as {
        ok: true
        params: { teamIds?: string[] }
      },
    ).not.toHaveProperty('params.teamIds')
  })

  test('rejects more than 100 requested team ids instead of silently truncating', async () => {
    const many = Array.from({ length: 101 }, (_, n) => `team-${String(n)}`)
    const result = await validateAuthorize(input({ teamIds: many }))

    expect(result).toMatchObject({
      ok: false,
      safe: true,
      error: 'invalid_request',
    })
    expect(result.ok ? '' : result.description).toContain('At most 100')
    expect(await validateAuthorize(input({ teamIds: many.slice(0, 100) }))).toMatchObject({
      ok: true,
    })
  })
})
