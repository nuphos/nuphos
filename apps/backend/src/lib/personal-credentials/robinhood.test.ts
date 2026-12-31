import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { personalCredentialDetails } from '@/lib/claude-code-preview/credential-hints'
import { partitionCredentials } from '@/lib/claude-code-preview/credential-listing'
import { hiddenSkills } from '@/lib/claude-code-preview/hidden-skills'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { createPersonalMcpProxyHandler, selectedPersonalMcpServers } from '@/lib/mcp/personal-proxy'
import {
  claimPersonalCredential,
  listPersonalCredentials,
  ownPersonalCredentialOptions,
} from '@/lib/personal-credentials'
import { callbackUrl } from '@/lib/personal-credentials/exchange'
import { clearCachedOAuth21Client } from '@/lib/personal-credentials/oauth21'
import { revokeQuietly } from '@/lib/personal-credentials/revoke'
import {
  exchangeRobinhoodGrant,
  isRobinhoodMcpEnabled,
  personalRobinhoodToken,
  startRobinhoodOAuth,
} from '@/lib/personal-credentials/robinhood'
import { useDb } from '@/lib/test/doubles/db'
import { personalCredentialPendingOAuth, personalCredentials } from '@/models'
import {
  allCredentialAccessFromOptions,
  expandAllCredentialAccess,
} from '@/routes/agent/credential-access'

import type { OAuth21Fetch } from './oauth21'
import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentCredentialOptions } from '@/routes/agent/types'

process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY = 'd'.repeat(64)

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

function fakeCollection(name: string) {
  return {
    async insertOne(doc: Doc) {
      table(name).push({ ...doc })

      return { insertedId: doc._id }
    },
    async findOne(filter: Doc) {
      const hit = table(name).find((d) => matches(d, filter))

      return hit ? { ...hit } : null
    },
    find(filter: Doc) {
      return {
        async toArray() {
          return table(name)
            .filter((d) => matches(d, filter))
            .map((d) => ({ ...d }))
        },
      }
    },
    async findOneAndDelete(filter: Doc) {
      const rows = table(name)
      const idx = rows.findIndex((d) => matches(d, filter))

      if (idx < 0) return null

      return rows.splice(idx, 1)[0]
    },
    async findOneAndUpdate(
      filter: Doc,
      update: { $set?: Doc; $unset?: Doc; $setOnInsert?: Doc },
      opts?: { upsert?: boolean; returnDocument?: 'before' | 'after' },
    ) {
      const rows = table(name)
      const idx = rows.findIndex((d) => matches(d, filter))

      if (idx < 0) {
        if (!opts?.upsert) return null
        const created = { ...(update.$setOnInsert ?? {}), ...filter, ...(update.$set ?? {}) }

        rows.push(created)

        return opts.returnDocument === 'before' ? null : { ...created }
      }
      const before = { ...rows[idx] }
      const next: Doc = { ...rows[idx], ...(update.$set ?? {}) }

      for (const k of Object.keys(update.$unset ?? {})) delete next[k]
      rows[idx] = next

      return opts?.returnDocument === 'before' ? before : { ...next }
    },
    async updateOne(filter: Doc, update: { $set?: Doc }) {
      const hit = table(name).find((d) => matches(d, filter))

      if (hit && update.$set) Object.assign(hit, update.$set)

      return { modifiedCount: hit ? 1 : 0 }
    },
  }
}

const MCP_URL = 'https://agent.robinhood.com/mcp/trading'
const AS_ORIGIN = 'https://agent.robinhood.com'
const REDIRECT_LOCAL = 'http://localhost:3100/personal-credentials/robinhood/callback'

function makeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')

  return `${h}.${p}.sig`
}

function makeOAuthFetch(revoked: string[] = []): OAuth21Fetch {
  return (async (url: string, init?: RequestInit) => {
    if (url.includes('/.well-known/oauth-protected-resource')) {
      return Response.json({
        resource: MCP_URL,
        authorization_servers: [AS_ORIGIN],
        scopes_supported: ['portfolio:read', 'orders:write'],
      })
    }
    if (url === `${AS_ORIGIN}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer: AS_ORIGIN,
        authorization_endpoint: `${AS_ORIGIN}/oauth/authorize`,
        token_endpoint: `${AS_ORIGIN}/oauth/token`,
        registration_endpoint: `${AS_ORIGIN}/oauth/register`,
        revocation_endpoint: `${AS_ORIGIN}/oauth/revoke`,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (url === `${AS_ORIGIN}/oauth/register`) {
      return Response.json({ client_id: 'rh-dcr-client-1' }, { status: 201 })
    }
    if (url === `${AS_ORIGIN}/oauth/token`) {
      return Response.json({
        access_token: makeJwt({ sub: 'rh-user-1', preferred_username: 'trader-demo' }),
        refresh_token: 'rh-refresh-1',
        token_type: 'Bearer',
        expires_in: 3600,
      })
    }
    if (url === `${AS_ORIGIN}/oauth/revoke`) {
      revoked.push(typeof init?.body === 'string' ? init.body : '')

      return new Response(null, { status: 200 })
    }

    return new Response('not found', { status: 404 })
  }) as unknown as OAuth21Fetch
}

describe('Robinhood Trading MCP personal OAuth 2.1 preset', () => {
  const prevPublic = config.agent.publicBackendUrl
  const prevPodNs = config.otel.podNamespace
  const prevRhFlag = config.agent.robinhoodMcpEnabled
  const prevCustomKey = config.byos.customMcp.encryptionKey
  const prevJwtSecret = config.auth.jwtSecret

  useDb({
    db: () => ({ collection: (name: string) => fakeCollection(name) }) as never,
  })

  beforeEach(() => {
    tables.clear()
    clearCachedOAuth21Client(`${AS_ORIGIN}/oauth/register`, REDIRECT_LOCAL)
    ;(config.agent as { publicBackendUrl?: string }).publicBackendUrl = 'http://localhost:3100'
    ;(config.otel as { podNamespace?: string }).podNamespace = undefined
    ;(config.agent as { robinhoodMcpEnabled: boolean }).robinhoodMcpEnabled = true
    ;(config.byos.customMcp as { encryptionKey?: string }).encryptionKey = 'd'.repeat(64)
    ;(config.auth as { jwtSecret?: string }).jwtSecret = 'test-jwt-secret-0123456789abcdef'
  })

  afterEach(() => {
    ;(config.agent as { publicBackendUrl?: string }).publicBackendUrl = prevPublic
    ;(config.otel as { podNamespace?: string }).podNamespace = prevPodNs
    ;(config.agent as { robinhoodMcpEnabled: boolean }).robinhoodMcpEnabled = prevRhFlag
    ;(config.byos.customMcp as { encryptionKey?: string }).encryptionKey = prevCustomKey
    ;(config.auth as { jwtSecret?: string }).jwtSecret = prevJwtSecret
  })

  test('callbackUrl permits http://localhost off-cluster for robinhood only, never in-cluster or other providers', () => {
    expect(callbackUrl('robinhood')).toBe(REDIRECT_LOCAL)
    expect(callbackUrl('github')).toBeNull()

    ;(config.otel as { podNamespace?: string }).podNamespace = 'nuphos-prod'
    expect(callbackUrl('robinhood')).toBeNull()

    ;(config.agent as { publicBackendUrl?: string }).publicBackendUrl = 'https://api.nuphos.example'
    expect(callbackUrl('robinhood')).toBe(
      'https://api.nuphos.example/personal-credentials/robinhood/callback',
    )
  })

  test('completes start -> exchange -> claim -> token -> revoke lifecycle', async () => {
    const fetchFn = makeOAuthFetch()
    const { authorizeUrl, state } = await startRobinhoodOAuth('user-1', { fetch: fetchFn })

    expect(authorizeUrl).toContain(`${AS_ORIGIN}/oauth/authorize`)
    expect(authorizeUrl).toContain('code_challenge_method=S256')
    expect(authorizeUrl).toContain(encodeURIComponent(REDIRECT_LOCAL))

    const pending = await personalCredentialPendingOAuth().findOne({ _id: state })

    expect(pending).not.toBeNull()
    const staged = await exchangeRobinhoodGrant(pending!, 'code-123', AS_ORIGIN, {
      fetch: fetchFn,
    })

    expect(staged.login).toBe('trader-demo')
    expect(staged.providerUserId).toBe('rh-user-1')

    await personalCredentialPendingOAuth().updateOne(
      { _id: state },
      {
        $set: {
          staged,
          codeHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        },
      },
    )
    const claimed = await claimPersonalCredential('user-1', 'robinhood', state, '')

    expect(claimed.provider).toBe('robinhood')
    expect(claimed.login).toBe('trader-demo')

    const listed = await listPersonalCredentials('user-1')

    expect(listed).toHaveLength(1)
    expect(listed[0]?.provider).toBe('robinhood')

    const tok = await personalRobinhoodToken('user-1')

    expect(tok.status).toBe('connected')

    const otherUserTok = await personalRobinhoodToken('user-2')

    expect(otherUserTok.status).toBe('not_connected')

    const stored = await personalCredentials().findOne({ userId: 'user-1', provider: 'robinhood' })

    expect(stored).not.toBeNull()
    await revokeQuietly(stored!)
  })

  test('a Robinhood server that publishes no OAuth metadata is not reported as a custom connector to switch to Static headers', async () => {
    const notFound = (() =>
      Promise.resolve(new Response('not found', { status: 404 }))) as unknown as OAuth21Fetch
    const error = await startRobinhoodOAuth('user-1', { fetch: notFound }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ status: 502, code: 'oauth_discovery_failed' })
    expect((error as Error).message).toContain('Robinhood Trading MCP')
    expect((error as Error).message).not.toContain('Static headers')
  })

  test('feature flag acts as an explicit opt-in kill switch even off-cluster when a grant exists', async () => {
    const teamId = new ObjectId().toHexString()

    await personalCredentials().insertOne({
      _id: new ObjectId(),
      userId: 'owner-1',
      provider: 'robinhood',
      providerUserId: 'rh-1',
      login: 'trader-demo',
      encryptedAccessToken: undefined,
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    ;(config.agent as { robinhoodMcpEnabled: boolean }).robinhoodMcpEnabled = false
    ;(config.otel as { podNamespace?: string }).podNamespace = undefined

    expect(isRobinhoodMcpEnabled()).toBe(false)
    await expect(startRobinhoodOAuth('owner-1')).rejects.toMatchObject({ status: 503 })
    expect(await ownPersonalCredentialOptions('owner-1', teamId)).toEqual([])

    const attachedWhenOff = await selectedPersonalMcpServers({
      conversationId: 'sess-1',
      teamId,
      actorUserId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      humanTurn: true,
      proxy: { baseUrl: 'http://localhost:3100/personal-mcp', authorization: 'Bearer tok' },
      resolveToken: async () => ({
        status: 'connected',
        token: 'tok',
        login: 'trader-demo',
        account: 'acct',
      }),
    })

    expect(attachedWhenOff.servers).toEqual([])

    const app = new Hono<{
      Variables: {
        userId: string
        teamId: string
        agent: { userId: string; sessionId: string; conversationOwnerUserId?: string }
      }
    }>()

    app.onError((err, c) =>
      c.json({ error: err.message }, ((err as { status?: number }).status ?? 500) as never),
    )
    app.use('*', async (c, next) => {
      c.set('userId', 'owner-1')
      c.set('teamId', teamId)
      c.set('agent', { userId: 'owner-1', sessionId: 'sess-1', conversationOwnerUserId: 'owner-1' })
      await next()
    })
    app.post(
      '/personal-mcp/:provider',
      createPersonalMcpProxyHandler({
        getAccess: (async () => ({ personalCredentialIds: ['robinhood'] })) as never,
        resolveToken: async () => ({
          status: 'connected',
          token: 'tok',
          login: 'trader-demo',
          account: 'acct',
        }),
      }),
    )

    const token = await mintPreviewMcpToken({
      userId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'sess-1',
      teamId,
      apiOrigin: 'http://localhost:3100',
      humanTurn: true,
    })
    const res = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })

    expect(res.status).toBe(404)
  })

  test('explicit opt-in excludes robinhood from All, expandAll, and unsetMeansAll', () => {
    const options = {
      awsRoles: [],
      gcpServiceAccounts: [],
      linodeAccounts: [],
      hetznerAccounts: [],
      tencentAccounts: [],
      aliyunAccounts: [],
      volcengineAccounts: [],
      azureAccounts: [],
      huaweiAccounts: [],
      onpremClusters: [],
      betterStackIntegrations: [],
      uptimeKumaInstances: [],
      linearWorkspaces: [],
      jiraSites: [],
      asanaAccounts: [],
      sentryAccounts: [],
      posthogIntegrations: [],
      plaudAccounts: [],
      tailscaleClients: [],
      zeaburProviders: [],
      vantaIntegrations: [],
      secureframeIntegrations: [],
      resendIntegrations: [],
      trelloIntegrations: [],
      figmaIntegrations: [],
      supabaseIntegrations: [],
      vercelIntegrations: [],
      canvaIntegrations: [],
      githubInstallations: [],
      gitlabBindings: [],
      grafanaInstances: [],
      sonarqubeIntegrations: [],
      notionIntegrations: [],
      upstashAccounts: [],
      cloudflareAccounts: [],
      instaboxAccounts: [],
      devices: [],
      mcpServers: [],
      personalCredentials: [
        { id: 'p1', provider: 'github', login: 'alice', status: 'connected' },
        { id: 'p2', provider: 'robinhood', login: 'trader-demo', status: 'connected' },
      ],
    } as unknown as AgentCredentialOptions

    const all = allCredentialAccessFromOptions(options, 'user-1', true)

    expect(all.personalCredentialIds).toEqual(['github'])

    const expanded = expandAllCredentialAccess(
      { allCredentials: true } as Partial<AgentCredentialAccess>,
      options,
    )

    expect(expanded.personalCredentialIds).toEqual(['github'])

    const expandedWithOptIn = expandAllCredentialAccess(
      {
        allCredentials: true,
        personalCredentialIds: ['robinhood'],
      } as Partial<AgentCredentialAccess>,
      options,
    )

    expect(expandedWithOptIn.personalCredentialIds).toEqual(['github', 'robinhood'])

    const partitionedUnset = partitionCredentials({}, options)

    expect(partitionedUnset.selected.map((e) => e.id)).toEqual(['github'])
    expect(partitionedUnset.unselected.map((e) => e.id)).toEqual(['robinhood'])

    const partitionedExplicit = partitionCredentials(
      { personalCredentialIds: ['robinhood'] },
      options,
    )

    expect(partitionedExplicit.selected.map((e) => e.id)).toEqual(['robinhood'])
    expect(partitionedExplicit.selected[0]?.credentialPath).toBeUndefined()
    expect(partitionedExplicit.selected[0]?.usage).toContain('skills/robinhood/SKILL.md')
  })

  test('credential-hints and hidden-skills wire robinhood without raw token vending', () => {
    const details = personalCredentialDetails({
      id: 'c1',
      provider: 'robinhood',
      login: 'trader-demo',
    })

    expect('credentialPath' in details).toBe(false)
    expect(details.usage).toContain('robinhood MCP server')
    expect(hiddenSkills([])).toContain('robinhood')
    expect(hiddenSkills([{ provider: 'personal', id: 'robinhood' }])).not.toContain('robinhood')
  })

  test('personal MCP proxy enforces interactive human-owner-only, rejects automated turns, sub-agents, teammates, and unselected chats', async () => {
    const seenAuth: string[] = []
    const teamId = new ObjectId().toHexString()
    const app = new Hono<{
      Variables: {
        userId: string
        teamId: string
        agent: { userId: string; sessionId: string; conversationOwnerUserId?: string }
      }
    }>()

    let currentAgent = {
      userId: 'owner-1',
      sessionId: 'sess-1',
      conversationOwnerUserId: 'owner-1',
    }
    let selectedPersonal: string[] = ['robinhood']

    app.onError((err, c) =>
      c.json({ error: err.message }, ((err as { status?: number }).status ?? 500) as never),
    )
    app.use('*', async (c, next) => {
      c.set('userId', currentAgent.userId)
      c.set('teamId', teamId)
      c.set('agent', currentAgent)
      await next()
    })
    app.post(
      '/personal-mcp/:provider',
      createPersonalMcpProxyHandler({
        getAccess: (async () => ({ personalCredentialIds: selectedPersonal })) as never,
        resolveToken: async () => ({
          status: 'connected',
          token: 'secret-rh-token',
          login: 'trader-demo',
          account: 'acct',
        }),
        fetch: (async (_url: string, init?: RequestInit) => {
          const headers = new Headers(init?.headers)

          seenAuth.push(headers.get('Authorization') ?? '')

          return Response.json({ jsonrpc: '2.0', id: 1, result: { ok: true } })
        }) as unknown as OAuth21Fetch,
      }),
    )

    const ownerHumanToken = await mintPreviewMcpToken({
      userId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'sess-1',
      teamId,
      apiOrigin: 'http://localhost:3100',
      humanTurn: true,
    })
    const automatedToken = await mintPreviewMcpToken({
      userId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'sess-1',
      teamId,
      apiOrigin: 'http://localhost:3100',
      humanTurn: false,
    })
    const subAgentToken = await mintPreviewMcpToken({
      userId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'sess-1',
      teamId,
      apiOrigin: 'http://localhost:3100',
      humanTurn: true,
      actor: 'session:parent-1',
    })
    const teammateToken = await mintPreviewMcpToken({
      userId: 'teammate-2',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'sess-1',
      teamId,
      apiOrigin: 'http://localhost:3100',
      humanTurn: true,
    })

    // 1. Owner interactive human turn succeeds and injects Bearer token server-side
    const okRes = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerHumanToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })

    expect(okRes.status).toBe(200)
    expect(seenAuth).toEqual(['Bearer secret-rh-token'])

    // 2. Automated turn (Trigger / webhook / email / Bot run without hum) is refused with 403
    const autoRes = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: { Authorization: `Bearer ${automatedToken}` },
    })

    expect(autoRes.status).toBe(403)

    // 3. Sub-agent Task token (carries act) is refused with 403
    const subRes = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: { Authorization: `Bearer ${subAgentToken}` },
    })

    expect(subRes.status).toBe(403)

    // 4. Teammate turn is refused with 403
    currentAgent = {
      userId: 'teammate-2',
      sessionId: 'sess-1',
      conversationOwnerUserId: 'owner-1',
    }
    const teammateRes = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: { Authorization: `Bearer ${teammateToken}` },
    })

    expect(teammateRes.status).toBe(403)

    // 5. Unselected conversation is refused with 403
    currentAgent = { userId: 'owner-1', sessionId: 'sess-1', conversationOwnerUserId: 'owner-1' }
    selectedPersonal = []
    const unselectedRes = await app.request('/personal-mcp/robinhood', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerHumanToken}` },
    })

    expect(unselectedRes.status).toBe(403)

    // 6. selectedPersonalMcpServers omits robinhood on automated, sub-agent, and teammate turns
    for (const bad of [
      { actorUserId: 'teammate-2', humanTurn: true, isSubAgent: false },
      { actorUserId: 'owner-1', humanTurn: false, isSubAgent: false },
      { actorUserId: 'owner-1', humanTurn: true, isSubAgent: true },
    ]) {
      const res = await selectedPersonalMcpServers({
        conversationId: 'sess-1',
        teamId,
        actorUserId: bad.actorUserId,
        conversationOwnerUserId: 'owner-1',
        humanTurn: bad.humanTurn,
        isSubAgent: bad.isSubAgent,
        proxy: { baseUrl: 'http://localhost:3100/personal-mcp', authorization: 'Bearer conv' },
      })

      expect(res.servers).toEqual([])
    }
  })
})
