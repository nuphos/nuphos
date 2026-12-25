import { afterEach, describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'
import { OutboundBlockedError } from '@/lib/net/safe-outbound'

import {
  assertSafeOAuthUrl,
  buildOAuth21AuthorizeUrl,
  clearCachedOAuth21Client,
  discoverOAuth21Metadata,
  exchangeOAuth21Code,
  generatePkce,
  OAuth21UpstreamError,
  pickTokenAuthMethod,
  refreshOAuth21Token,
  registerOAuth21Client,
  revokeOAuth21Token,
} from './oauth21'

import type { OAuth21Fetch } from './oauth21'

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

afterEach(() => {
  clearCachedOAuth21Client()
})

describe('oauth21 discovery & SSRF hardening', () => {
  test('discovers RFC 9728 path-aware protected resource and RFC 8414 auth server metadata', async () => {
    const calls: string[] = []
    const fakeFetch: OAuth21Fetch = async (url) => {
      calls.push(url)
      if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp') {
        return jsonResponse({
          resource: 'https://mcp.example.com/v1/mcp',
          authorization_servers: ['https://auth.example.com/tenant'],
          scopes_supported: ['mcp:read', 'mcp:write'],
        })
      }
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server/tenant') {
        return jsonResponse({
          issuer: 'https://auth.example.com/tenant',
          authorization_endpoint: 'https://auth.example.com/tenant/authorize',
          token_endpoint: 'https://auth.example.com/tenant/token',
          registration_endpoint: 'https://auth.example.com/tenant/register',
          revocation_endpoint: 'https://auth.example.com/tenant/revoke',
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
        })
      }

      return new Response('not found', { status: 404 })
    }

    const meta = await discoverOAuth21Metadata('https://mcp.example.com/v1/mcp', fakeFetch)

    expect(meta).toEqual({
      issuer: 'https://auth.example.com/tenant',
      authorizationEndpoint: 'https://auth.example.com/tenant/authorize',
      tokenEndpoint: 'https://auth.example.com/tenant/token',
      registrationEndpoint: 'https://auth.example.com/tenant/register',
      revocationEndpoint: 'https://auth.example.com/tenant/revoke',
      tokenEndpointAuthMethods: ['none', 'client_secret_basic'],
      scopesSupported: ['mcp:read', 'mcp:write'],
      resource: 'https://mcp.example.com/v1/mcp',
    })
    expect(calls).toEqual([
      'https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp',
      'https://auth.example.com/.well-known/oauth-authorization-server/tenant',
    ])
  })

  test('falls back to WWW-Authenticate resource_metadata header on 401 probe', async () => {
    const fakeFetch: OAuth21Fetch = async (url) => {
      if (url === 'https://mcp.example.com/mcp') {
        return new Response('unauthorized', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer resource_metadata="https://mcp.example.com/meta/resource.json"',
          },
        })
      }
      if (url === 'https://mcp.example.com/meta/resource.json') {
        return jsonResponse({ authorization_servers: ['https://idp.example.com'] })
      }
      if (url === 'https://idp.example.com/.well-known/oauth-authorization-server') {
        return jsonResponse({
          authorization_endpoint: 'https://idp.example.com/oauth/authorize',
          token_endpoint: 'https://idp.example.com/oauth/token',
        })
      }

      return new Response('not found', { status: 404 })
    }

    const meta = await discoverOAuth21Metadata('https://mcp.example.com/mcp', fakeFetch)

    expect(meta.authorizationEndpoint).toBe('https://idp.example.com/oauth/authorize')
    expect(meta.tokenEndpoint).toBe('https://idp.example.com/oauth/token')
  })

  test('blocks HTTP public URLs, private hosts, embedded credentials, and unsafe discovered endpoints', async () => {
    expect(() => assertSafeOAuthUrl('http://mcp.example.com/mcp')).toThrow('https://')
    expect(() => assertSafeOAuthUrl('https://127.0.0.1/mcp')).toThrow('private')
    expect(() => assertSafeOAuthUrl('https://user:pass@mcp.example.com/mcp')).toThrow(
      'embedded credentials',
    )

    const ssrfMetaFetch: OAuth21Fetch = async (url) => {
      if (url === 'https://mcp.example.com/.well-known/oauth-authorization-server') {
        return jsonResponse({
          authorization_endpoint: 'https://mcp.example.com/authorize',
          token_endpoint: 'http://169.254.169.254/latest/meta-data',
        })
      }

      return new Response('not found', { status: 404 })
    }

    await expect(
      discoverOAuth21Metadata('https://mcp.example.com/mcp', ssrfMetaFetch),
    ).rejects.toThrow('Token endpoint')

    const dnsBlockedFetch: OAuth21Fetch = async () => {
      throw new OutboundBlockedError('Host resolves to a private IP', 400)
    }

    await expect(
      discoverOAuth21Metadata('https://rebind.example.com/mcp', dnsBlockedFetch),
    ).rejects.toThrow('private IP')
  })

  test('rejects RFC 9728 resource mismatch and RFC 8414 issuer mismatch', async () => {
    const badResourceFetch: OAuth21Fetch = async (url) => {
      if (url.includes('oauth-protected-resource')) {
        return jsonResponse({
          resource: 'https://other.example.com/mcp',
          authorization_servers: ['https://auth.example.com'],
        })
      }

      return new Response('not found', { status: 404 })
    }

    await expect(
      discoverOAuth21Metadata('https://mcp.example.com/mcp', badResourceFetch),
    ).rejects.toThrow('Protected resource metadata')

    const badIssuerFetch: OAuth21Fetch = async (url) => {
      if (url === 'https://mcp.example.com/.well-known/oauth-authorization-server') {
        return jsonResponse({
          issuer: 'https://evil-issuer.example.com',
          authorization_endpoint: 'https://mcp.example.com/authorize',
          token_endpoint: 'https://mcp.example.com/token',
        })
      }

      return new Response('not found', { status: 404 })
    }

    await expect(
      discoverOAuth21Metadata('https://mcp.example.com/mcp', badIssuerFetch),
    ).rejects.toThrow('issuer does not match')
  })

  test('refuses servers that advertise PKCE methods without S256', async () => {
    const fakeFetch: OAuth21Fetch = async (url) => {
      if (url.endsWith('/.well-known/oauth-authorization-server')) {
        return jsonResponse({
          authorization_endpoint: 'https://mcp.example.com/authorize',
          token_endpoint: 'https://mcp.example.com/token',
          code_challenge_methods_supported: ['plain'],
        })
      }

      return new Response('not found', { status: 404 })
    }

    await expect(discoverOAuth21Metadata('https://mcp.example.com/mcp', fakeFetch)).rejects.toThrow(
      'PKCE S256',
    )
  })
  test('answers 400 oauth_metadata_not_found only when every metadata URL is 404', async () => {
    const fakeFetch: OAuth21Fetch = async () => new Response('not found', { status: 404 })

    const error = await discoverOAuth21Metadata('https://mcp.example.com/mcp', fakeFetch).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({
      status: 400,
      code: 'oauth_metadata_not_found',
      details: {
        attempts: [
          {
            url: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
            outcome: 'HTTP 404',
          },
          {
            url: 'https://mcp.example.com/.well-known/oauth-protected-resource',
            outcome: 'HTTP 404',
          },
          {
            url: 'https://mcp.example.com/.well-known/oauth-authorization-server',
            outcome: 'HTTP 404',
          },
          { url: 'https://mcp.example.com/.well-known/openid-configuration', outcome: 'HTTP 404' },
        ],
      },
    })
    expect((error as AppError).message).toContain('Static headers')
  })

  test('keeps 502 oauth_discovery_failed and names each failure when metadata is not just missing', async () => {
    const fakeFetch: OAuth21Fetch = async (url) => {
      if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource/ads') {
        return jsonResponse({
          resource: 'https://mcp.example.com/ads',
          authorization_servers: ['https://auth.example.com/ads'],
        })
      }
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server/ads') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://login.example.com/login?next=secret-token' },
        })
      }
      if (url === 'https://auth.example.com/.well-known/openid-configuration/ads') {
        throw new Error('socket hang up')
      }
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
        return new Response('<html></html>', { status: 200 })
      }
      if (url === 'https://auth.example.com/.well-known/openid-configuration') {
        return jsonResponse({ issuer: 'https://auth.example.com/ads' })
      }

      return new Response('not found', { status: 404 })
    }

    const error = await discoverOAuth21Metadata('https://mcp.example.com/ads', fakeFetch).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({
      status: 502,
      code: 'oauth_discovery_failed',
      details: {
        attempts: [
          {
            url: 'https://mcp.example.com/.well-known/oauth-protected-resource/ads',
            outcome: 'ok',
          },
          {
            url: 'https://auth.example.com/.well-known/oauth-authorization-server/ads',
            outcome: 'redirect HTTP 302 to https://login.example.com/login',
          },
          {
            url: 'https://auth.example.com/.well-known/openid-configuration/ads',
            outcome: 'network error',
          },
          {
            url: 'https://auth.example.com/.well-known/oauth-authorization-server',
            outcome: 'not JSON',
          },
          {
            url: 'https://auth.example.com/.well-known/openid-configuration',
            outcome: 'missing authorization_endpoint or token_endpoint',
          },
        ],
      },
    })
    const message = (error as AppError).message

    expect(message).toContain(
      'https://auth.example.com/.well-known/oauth-authorization-server/ads (redirect HTTP 302 to https://login.example.com/login)',
    )
    expect(message).not.toContain('secret-token')
  })

  test('keeps 502 when some metadata URLs are 404 and another fails differently', async () => {
    const fakeFetch: OAuth21Fetch = async (url) => {
      if (url === 'https://mcp.example.com/.well-known/oauth-authorization-server') {
        return new Response('unavailable', { status: 503 })
      }

      return new Response('not found', { status: 404 })
    }

    await expect(
      discoverOAuth21Metadata('https://mcp.example.com/mcp', fakeFetch),
    ).rejects.toMatchObject({ status: 502, code: 'oauth_discovery_failed' })
  })
})

describe('oauth21 DCR, PKCE, token exchange, refresh & revocation', () => {
  test('registers via DCR, caches per (endpoint, redirectUri), and re-registers after cache clear', async () => {
    let calls = 0
    const fakeFetch: OAuth21Fetch = async (_url, init) => {
      calls += 1
      const sent = JSON.parse(String(init?.body)) as Record<string, unknown>

      expect(sent.token_endpoint_auth_method).toBe('none')
      expect(sent.redirect_uris).toEqual(['https://api.example.com/callback'])
      expect(sent.client_uri).toBe('https://api.example.com')

      return jsonResponse({ client_id: `dcr-client-${String(calls)}` })
    }

    const first = await registerOAuth21Client(
      'https://auth.example.com/register',
      'https://api.example.com/callback',
      fakeFetch,
    )
    const second = await registerOAuth21Client(
      'https://auth.example.com/register',
      'https://api.example.com/callback',
      fakeFetch,
    )

    expect(first).toBe('dcr-client-1')
    expect(second).toBe('dcr-client-1')
    expect(calls).toBe(1)

    clearCachedOAuth21Client(
      'https://auth.example.com/register',
      'https://api.example.com/callback',
    )
    const third = await registerOAuth21Client(
      'https://auth.example.com/register',
      'https://api.example.com/callback',
      fakeFetch,
    )

    expect(third).toBe('dcr-client-2')
  })

  test('builds PKCE S256 authorize URL and exchanges/refreshes/revokes for public & confidential clients', async () => {
    const pkce = generatePkce()
    const authorizeUrl = buildOAuth21AuthorizeUrl({
      authorizationEndpoint: 'https://auth.example.com/authorize',
      clientId: 'client-1',
      redirectUri: 'https://api.example.com/callback',
      state: 'state-1',
      codeChallenge: pkce.challenge,
      scopes: ['read', 'write'],
      resource: 'https://mcp.example.com/mcp',
    })
    const parsed = new URL(authorizeUrl)

    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(parsed.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(parsed.searchParams.get('scope')).toBe('read write')
    expect(parsed.searchParams.get('resource')).toBe('https://mcp.example.com/mcp')

    const seen: { url: string; auth: string | null; body: string }[] = []
    const fakeFetch: OAuth21Fetch = async (url, init) => {
      const headers = new Headers(init?.headers)

      seen.push({ url, auth: headers.get('authorization'), body: String(init?.body ?? '') })
      if (url.endsWith('/revoke')) return new Response(null, { status: 200 })

      return jsonResponse({
        access_token: 'tok-new',
        refresh_token: 'ref-new',
        expires_in: 3600,
      })
    }

    const exchanged = await exchangeOAuth21Code(
      {
        tokenEndpoint: 'https://auth.example.com/token',
        clientId: 'client-1',
        redirectUri: 'https://api.example.com/callback',
        code: 'code-1',
        codeVerifier: pkce.verifier,
      },
      fakeFetch,
    )

    expect(exchanged.accessToken).toBe('tok-new')
    expect(exchanged.refreshToken).toBe('ref-new')
    expect(seen[0]?.auth).toBeNull()
    expect(seen[0]?.body).toContain('code_verifier=')

    expect(pickTokenAuthMethod(true, ['client_secret_basic'])).toBe('client_secret_basic')
    const refreshed = await refreshOAuth21Token(
      {
        tokenEndpoint: 'https://auth.example.com/token',
        clientId: 'client-1',
        clientSecret: 'sec-1',
        authMethod: 'client_secret_basic',
        refreshToken: 'ref-old',
      },
      fakeFetch,
    )

    expect(refreshed.accessToken).toBe('tok-new')
    expect(seen[1]?.auth).toBe(`Basic ${Buffer.from('client-1:sec-1').toString('base64')}`)

    await revokeOAuth21Token(
      {
        revocationEndpoint: 'https://auth.example.com/revoke',
        clientId: 'client-1',
        token: 'tok-new',
      },
      fakeFetch,
    )
    expect(seen[2]?.url).toBe('https://auth.example.com/revoke')
    expect(seen[2]?.body).toContain('token=tok-new')
  })

  test('does not echo raw upstream error bodies into thrown error messages', async () => {
    const fakeFetch: OAuth21Fetch = async () =>
      jsonResponse({ error: 'invalid_grant', secret_echo: 'super-secret-value' }, 400)

    try {
      await refreshOAuth21Token(
        {
          tokenEndpoint: 'https://auth.example.com/token',
          clientId: 'client-1',
          refreshToken: 'bad',
        },
        fakeFetch,
      )
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(OAuth21UpstreamError)
      expect((error as OAuth21UpstreamError).oauthError).toBe('invalid_grant')
      expect((error as Error).message).not.toContain('super-secret-value')
    }
  })
})
