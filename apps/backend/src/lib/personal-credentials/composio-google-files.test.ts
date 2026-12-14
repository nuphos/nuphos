import { afterEach, describe, expect, test } from 'bun:test'

import { composioConnection, composioToolProvider } from './composio'
import { GOOGLE_PROVIDERS, googleAuthorizeUrl, isGoogleProvider } from './google'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('Google Sheets, Docs and Slides tools', () => {
  test('each toolkit runs as its own provider', () => {
    expect(composioToolProvider('GOOGLESHEETS_BATCH_UPDATE')).toBe('google-sheets')
    expect(composioToolProvider('GOOGLEDOCS_CREATE_DOCUMENT')).toBe('google-docs')
    expect(composioToolProvider('GOOGLESLIDES_PRESENTATIONS_GET')).toBe('google-slides')
    expect(composioToolProvider('GOOGLEDRIVE_FIND_FILE')).toBe('google-drive')
  })

  test('the whole toolkit runs, including the tools that need the managed config’s drive scope', () => {
    // Unlike Gmail and Calendar, nothing here is narrowed: see the note above BLOCKED in composio.ts.
    expect(composioToolProvider('GOOGLESHEETS_SEARCH_SPREADSHEETS')).toBe('google-sheets')
    expect(composioToolProvider('GOOGLEDOCS_SEARCH_DOCUMENTS')).toBe('google-docs')
    expect(composioToolProvider('GOOGLESLIDES_COPY_PRESENTATION')).toBe('google-slides')
  })

  test('trigger slugs and other toolkits are refused', () => {
    expect(composioToolProvider('GOOGLESHEETS_AGGREGATE_METRIC_CHANGED_TRIGGER')).toBeNull()
    expect(composioToolProvider('GOOGLEDOCS_DOCUMENT_CREATED_TRIGGER')).toBeNull()
    expect(composioToolProvider('GOOGLESHEETS-BATCH')).toBeNull()
    expect(composioToolProvider('GITHUB_CREATE_ISSUE')).toBeNull()
  })
})

describe('Google Sheets, Docs and Slides grants', () => {
  test('are Google providers', () => {
    for (const provider of ['google-sheets', 'google-docs', 'google-slides']) {
      expect(GOOGLE_PROVIDERS).toContain(provider as never)
      expect(isGoogleProvider(provider)).toBe(true)
    }
  })

  test('ask Google for the scope of their own file type only', () => {
    const scopeOf = (provider: 'google-sheets' | 'google-docs' | 'google-slides') =>
      new URL(
        googleAuthorizeUrl({
          provider,
          clientId: 'c',
          redirectUri: 'https://x/cb',
          state: 's',
          codeChallenge: 'h',
        }),
      ).searchParams.get('scope')

    expect(scopeOf('google-sheets')).toBe(
      'openid email https://www.googleapis.com/auth/spreadsheets',
    )
    expect(scopeOf('google-docs')).toBe('openid email https://www.googleapis.com/auth/documents')
    expect(scopeOf('google-slides')).toBe(
      'openid email https://www.googleapis.com/auth/presentations',
    )
  })
})

describe('connecting Sheets through Composio', () => {
  const answer = (account: unknown, proxy: unknown, proxyStatus = 200) => {
    const calls: { url: string; body: unknown }[] = []

    globalThis.fetch = ((url: string, init?: RequestInit) => {
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      if (url.includes('/tools/execute/proxy')) {
        return Promise.resolve(Response.json(proxy, { status: proxyStatus }))
      }

      return Promise.resolve(Response.json(account))
    }) as unknown as typeof fetch

    return calls
  }

  test('names the account from Google userinfo, asked through the connection', async () => {
    const calls = answer({ status: 'ACTIVE' }, { status: 200, data: { email: 'a@example.com' } })

    expect(await composioConnection('google-sheets', 'ca_1', 't:u')).toEqual({
      login: 'a@example.com',
    })
    const proxy = calls.find((c) => c.url.endsWith('/tools/execute/proxy'))

    expect(proxy?.body).toMatchObject({
      connected_account_id: 'ca_1',
      endpoint: 'https://www.googleapis.com/oauth2/v3/userinfo',
      method: 'GET',
    })
  })

  test('falls back to a generic name when userinfo is refused', async () => {
    answer({ status: 'ACTIVE' }, { error: { message: 'nope' } }, 400)

    expect(await composioConnection('google-docs', 'ca_1', 't:u')).toEqual({
      login: 'Google account',
    })
  })

  test('is not connected until Composio says the account is active', async () => {
    answer({ status: 'INITIATED' }, {})

    expect(await composioConnection('google-slides', 'ca_1', 't:u')).toBeNull()
  })
})
