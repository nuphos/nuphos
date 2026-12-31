import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import {
  claimCustomMcpOAuth,
  customMcpClientMetadata,
  customMcpOAuthStatuses,
  disconnectCustomMcpOAuth,
  personalCustomMcpToken,
  revokeAllGrantsForCustomMcpServer,
  stageCustomMcpOAuth,
  startCustomMcpOAuth,
} from './custom-mcp-oauth'
import { clearCachedOAuth21Client } from './oauth21'

import type { OAuth21Fetch } from './oauth21'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'c'.repeat(64)

type Doc = Record<string, unknown>
const tables = new Map<string, Doc[]>()
const table = (name: string) => {
  const rows = tables.get(name) ?? []

  tables.set(name, rows)

  return rows
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, want]) => {
    if (want && typeof want === 'object' && !Array.isArray(want) && !(want instanceof ObjectId)) {
      const ops = want as Record<string, unknown>

      if ('$exists' in ops) return (field in doc && doc[field] !== undefined) === ops.$exists
      if ('$gt' in ops) return (doc[field] as Date) > (ops.$gt as Date)
      if ('$in' in ops) return (ops.$in as unknown[]).map(String).includes(String(doc[field]))
    }

    return String(doc[field]) === String(want)
  })
}

function collection(name: string) {
  const rows = table(name)

  return {
    find: (filter: Doc) => ({
      toArray: async () => rows.filter((row) => matches(row, filter)),
    }),
    findOne: async (filter: Doc) => rows.find((row) => matches(row, filter)) ?? null,
    insertOne: async (doc: Doc) => {
      rows.push({ ...doc })
    },
    findOneAndDelete: async (filter: Doc) => {
      const index = rows.findIndex((row) => matches(row, filter))

      if (index < 0) return null

      return rows.splice(index, 1)[0] ?? null
    },
    findOneAndUpdate: async (
      filter: Doc,
      update: { $set?: Doc; $unset?: Doc; $setOnInsert?: Doc },
      opts?: { upsert?: boolean; returnDocument?: 'before' | 'after' },
    ) => {
      const existing = rows.find((row) => matches(row, filter))

      if (existing) {
        const before = { ...existing }

        if (update.$set) Object.assign(existing, update.$set)
        if (update.$unset) {
          for (const key of Object.keys(update.$unset)) delete existing[key]
        }

        return opts?.returnDocument === 'before' ? before : existing
      }
      if (!opts?.upsert) return null
      const inserted = { ...filter, ...(update.$setOnInsert ?? {}), ...(update.$set ?? {}) }

      rows.push(inserted)

      return opts?.returnDocument === 'before' ? null : inserted
    },
    deleteMany: async (filter: Doc) => {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i]!, filter)) rows.splice(i, 1)
      }
    },
    updateOne: async (filter: Doc, update: { $set?: Doc }) => {
      const row = rows.find((candidate) => matches(candidate, filter))

      if (row && update.$set) Object.assign(row, update.$set)
    },
  }
}

useDb({ db: () => ({ collection }) as never })

let memberActive = true

useIdentity({
  getTeamMembership: async () =>
    memberActive ? ({ role: 'EDITOR', team: { name: 'Alpha' } } as never) : null,
})

const prevPublicBackendUrl = config.agent.publicBackendUrl

beforeEach(() => {
  tables.clear()
  clearCachedOAuth21Client()
  memberActive = true
  ;(config.agent as { publicBackendUrl: string | undefined }).publicBackendUrl =
    'https://api.nuphos.test'
})

afterEach(() => {
  ;(config.agent as { publicBackendUrl: string | undefined }).publicBackendUrl =
    prevPublicBackendUrl
})

function fakeOAuthUpstream(): { fetch: OAuth21Fetch; tokenPosts: string[] } {
  const tokenPosts: string[] = []
  const fetch: OAuth21Fetch = async (url, init) => {
    if (url.endsWith('/.well-known/oauth-authorization-server')) {
      return new Response(
        JSON.stringify({
          issuer: 'https://mcp.example.com',
          authorization_endpoint: 'https://mcp.example.com/oauth/authorize',
          token_endpoint: 'https://mcp.example.com/oauth/token',
          registration_endpoint: 'https://mcp.example.com/oauth/register',
          revocation_endpoint: 'https://mcp.example.com/oauth/revoke',
          code_challenge_methods_supported: ['S256'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (url.endsWith('/oauth/register')) {
      return new Response(JSON.stringify({ client_id: 'dcr-client-abc' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.endsWith('/oauth/token')) {
      tokenPosts.push(String(init?.body ?? ''))

      return new Response(
        JSON.stringify({
          access_token: 'access-tok-1',
          refresh_token: 'refresh-tok-1',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    return new Response('not found', { status: 404 })
  }

  return { fetch, tokenPosts }
}

describe('custom MCP personal OAuth 2.1 flow', () => {
  test('completes start -> callback stage -> claim with strict per-user isolation', async () => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'LinearMCP',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
      oauth: { scopes: ['read'] },
    })

    const upstream = fakeOAuthUpstream()
    const started = await startCustomMcpOAuth(
      'alice',
      'team-1',
      serverId.toHexString(),
      upstream.fetch,
    )
    const authUrl = new URL(started.authorizeUrl)

    expect(authUrl.origin + authUrl.pathname).toBe('https://mcp.example.com/oauth/authorize')
    expect(authUrl.searchParams.get('client_id')).toBe('dcr-client-abc')
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      `https://api.nuphos.test/personal-credentials/${CUSTOM_MCP_PROVIDER}/callback`,
    )
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('scope')).toBe('read')

    const staged = await stageCustomMcpOAuth(
      started.state,
      'upstream-code',
      'https://mcp.example.com',
      upstream.fetch,
    )

    expect(staged.serverId).toBe(serverId.toHexString())
    expect(upstream.tokenPosts[0]).toContain('code=upstream-code')
    expect(upstream.tokenPosts[0]).toContain('code_verifier=')

    // Another user cannot claim Alice's staged grant.
    await expect(claimCustomMcpOAuth('bob', staged.state, staged.code)).rejects.toThrow(
      'No approved sign-in',
    )

    // Re-stage? No: failed claim above did not delete Alice's pending doc because userId didn't match.
    const claimed = await claimCustomMcpOAuth('alice', staged.state, staged.code)

    expect(claimed.status).toBe('connected')
    expect(claimed.serverId).toBe(serverId.toHexString())
    // The server does not say who signed in, so this sign-in gets an id of its own.
    expect(table('personal_credentials')[0]?.signInId).toBeString()

    // Alice gets her decrypted token; Bob has no access to Alice's grant.
    expect(
      await personalCustomMcpToken(
        'alice',
        'team-1',
        serverId.toHexString(),
        'https://mcp.example.com/mcp',
      ),
    ).toEqual({
      status: 'connected',
      token: 'access-tok-1',
      account: expect.any(String),
    })
    expect(
      await personalCustomMcpToken(
        'bob',
        'team-1',
        serverId.toHexString(),
        'https://mcp.example.com/mcp',
      ),
    ).toEqual({
      status: 'not_signed_in',
    })

    const aliceStatuses = await customMcpOAuthStatuses('alice', 'team-1', [
      { id: serverId.toHexString(), url: 'https://mcp.example.com/mcp' },
    ])
    const bobStatuses = await customMcpOAuthStatuses('bob', 'team-1', [
      { id: serverId.toHexString(), url: 'https://mcp.example.com/mcp' },
    ])

    expect(aliceStatuses.get(serverId.toHexString())).toBe('connected')
    expect(bobStatuses.get(serverId.toHexString())).toBeUndefined()

    // A legacy grant missing customMcpServerUrl must not report as connected (matching delivery).
    table('personal_credentials').push({
      _id: new ObjectId(),
      userId: 'charlie',
      provider: 'custom-mcp',
      teamId: 'team-1',
      customMcpServerId: serverId.toHexString(),
      providerUserId: `team-1:${serverId.toHexString()}`,
      login: 'LinearMCP',
      workspaceName: null,
      encryptedAccessToken: table('personal_credentials')[0]?.encryptedAccessToken,
      encryptedRefreshToken: null,
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      connectedAt: new Date(),
      updatedAt: new Date(),
    })
    const charlieStatuses = await customMcpOAuthStatuses('charlie', 'team-1', [
      { id: serverId.toHexString(), url: 'https://mcp.example.com/mcp' },
    ])

    expect(charlieStatuses.get(serverId.toHexString())).toBeUndefined()

    // Disconnect removes only Alice's grant.
    await disconnectCustomMcpOAuth('alice', 'team-1', serverId.toHexString())
    expect(
      await personalCustomMcpToken(
        'alice',
        'team-1',
        serverId.toHexString(),
        'https://other.example.com/mcp',
      ),
    ).toEqual({
      status: 'not_signed_in',
    })
    expect(
      await personalCustomMcpToken(
        'alice',
        'team-1',
        serverId.toHexString(),
        'https://mcp.example.com/mcp',
      ),
    ).toEqual({
      status: 'not_signed_in',
    })
  })

  test('says why when the server refuses to register Nuphos as a client', async () => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'AllowListedOnly',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
    })

    const upstream = fakeOAuthUpstream()
    const refusing: OAuth21Fetch = async (url, init) =>
      url.endsWith('/oauth/register')
        ? new Response(JSON.stringify({ error: 'invalid_redirect_uri' }), { status: 400 })
        : upstream.fetch(url, init)

    const callback = 'https://api.nuphos.test/personal-credentials/custom-mcp/callback'

    await expect(
      startCustomMcpOAuth('alice', 'team-1', serverId.toHexString(), refusing),
    ).rejects.toMatchObject({
      status: 400,
      code: 'oauth_registration_failed',
      message: expect.stringContaining(`allow ${callback} and try again`),
      details: { httpStatus: 400, oauthError: 'invalid_redirect_uri', redirectUri: callback },
    })
  })

  test.each([
    ['registration is rate limited', 429, {}, 'oauth_registration_unavailable'],
    [
      'a client secret is stored',
      400,
      { oauth: { encryptedClientSecret: 'stored' } },
      'oauth_registration_failed',
    ],
  ])('does not use the metadata document when %s', async (_name, status, extra, code) => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'NoFallback',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
      ...extra,
    })

    const upstream = fakeOAuthUpstream()
    const refusing: OAuth21Fetch = async (url, init) => {
      if (url.endsWith('/oauth/register')) {
        return new Response(JSON.stringify({ error: 'refused' }), { status })
      }
      const res = await upstream.fetch(url, init)

      if (!url.endsWith('/.well-known/oauth-authorization-server')) return res

      return Response.json({
        ...((await res.json()) as object),
        client_id_metadata_document_supported: true,
      })
    }

    await expect(
      startCustomMcpOAuth('alice', 'team-1', serverId.toHexString(), refusing),
    ).rejects.toMatchObject({ code })
  })

  test.each([
    ['registration is refused', true],
    ['there is no registration endpoint', false],
  ])('identifies itself by metadata document URL when %s', async (_name, hasEndpoint) => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'MetadataDocument',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
    })

    const upstream = fakeOAuthUpstream()
    const readsDocuments: OAuth21Fetch = async (url, init) => {
      if (url.endsWith('/oauth/register')) {
        return new Response(JSON.stringify({ error: 'invalid_redirect_uri' }), { status: 400 })
      }
      const res = await upstream.fetch(url, init)

      if (!url.endsWith('/.well-known/oauth-authorization-server')) return res
      const metadata = (await res.json()) as Record<string, unknown>

      if (!hasEndpoint) delete metadata.registration_endpoint

      return Response.json({ ...metadata, client_id_metadata_document_supported: true })
    }

    const started = await startCustomMcpOAuth(
      'alice',
      'team-1',
      serverId.toHexString(),
      readsDocuments,
    )
    const clientId = 'https://api.nuphos.test/personal-credentials/custom-mcp/client-metadata.json'

    expect(new URL(started.authorizeUrl).searchParams.get('client_id')).toBe(clientId)
    expect(customMcpClientMetadata()).toMatchObject({
      client_id: clientId,
      redirect_uris: ['https://api.nuphos.test/personal-credentials/custom-mcp/callback'],
      token_endpoint_auth_method: 'none',
    })
  })

  test('names the redirect URL to register when there is no client registration', async () => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'ManualOnly',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
    })

    const upstream = fakeOAuthUpstream()
    const noRegistration: OAuth21Fetch = async (url, init) => {
      const res = await upstream.fetch(url, init)

      if (!url.endsWith('/.well-known/oauth-authorization-server')) return res
      const metadata = (await res.json()) as Record<string, unknown>

      delete metadata.registration_endpoint

      return new Response(JSON.stringify(metadata), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    await expect(
      startCustomMcpOAuth('alice', 'team-1', serverId.toHexString(), noRegistration),
    ).rejects.toMatchObject({
      code: 'oauth_client_id_required',
      message: expect.stringContaining(
        'register https://api.nuphos.test/personal-credentials/custom-mcp/callback as its redirect URL',
      ),
    })
  })

  test.each([
    ['is rate limited', async () => new Response('{}', { status: 429 }), '(HTTP 429). Try again.'],
    [
      'cannot be reached',
      async (): Promise<Response> => {
        throw new TypeError('connection refused')
      },
      'with this MCP server. Try again.',
    ],
  ])('asks to try again when registration %s', async (_name, register, message) => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'Flaky',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
    })

    const upstream = fakeOAuthUpstream()
    const failing: OAuth21Fetch = async (url, init) =>
      url.endsWith('/oauth/register') ? register() : upstream.fetch(url, init)

    await expect(
      startCustomMcpOAuth('alice', 'team-1', serverId.toHexString(), failing),
    ).rejects.toMatchObject({
      status: 503,
      code: 'oauth_registration_unavailable',
      message: expect.stringContaining(message),
    })
  })

  test('supports manual clientId/clientSecret fallback and rejects callback if server URL changed', async () => {
    const serverId = new ObjectId()

    table('team_mcp_servers').push({
      _id: serverId,
      teamId: 'team-1',
      name: 'ManualOAuth',
      url: 'https://mcp.example.com/mcp',
      authType: 'oauth',
      headers: [],
      oauth: {
        clientId: 'manual-client',
        encryptedClientSecret: encryptCustomMcpSecret('manual-secret'),
      },
    })

    const upstream = fakeOAuthUpstream()
    const started = await startCustomMcpOAuth(
      'alice',
      'team-1',
      serverId.toHexString(),
      upstream.fetch,
    )

    expect(new URL(started.authorizeUrl).searchParams.get('client_id')).toBe('manual-client')

    // Admin changes URL mid-flight -> callback refuses to exchange.
    table('team_mcp_servers')[0]!.url = 'https://other.example.com/mcp'
    await expect(
      stageCustomMcpOAuth(started.state, 'code-1', undefined, upstream.fetch),
    ).rejects.toThrow('URL changed')
    expect(upstream.tokenPosts).toHaveLength(0)
  })

  test('revokeAllGrantsForCustomMcpServer clears grants for every member on server delete/switch', async () => {
    const serverId = new ObjectId().toHexString()

    table('personal_credentials').push(
      {
        _id: new ObjectId(),
        userId: 'alice',
        provider: CUSTOM_MCP_PROVIDER,
        teamId: 'team-1',
        customMcpServerId: serverId,
      },
      {
        _id: new ObjectId(),
        userId: 'bob',
        provider: CUSTOM_MCP_PROVIDER,
        teamId: 'team-1',
        customMcpServerId: serverId,
      },
      { _id: new ObjectId(), userId: 'alice', provider: 'github' },
    )
    await revokeAllGrantsForCustomMcpServer('team-1', serverId)
    expect(table('personal_credentials')).toHaveLength(1)
    expect(table('personal_credentials')[0]?.provider).toBe('github')
  })
})
