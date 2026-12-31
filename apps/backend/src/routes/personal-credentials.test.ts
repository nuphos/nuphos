import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { AppError } from '@/lib/errors'
import { deleteAllPersonalCredentials } from '@/lib/personal-credentials'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { useHeldAccounts } from '@/lib/test/doubles/held-accounts'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'

import { personalCredentialTokenRoutes } from './personal-credential-handouts'
import { personalCredentialRoutes } from './personal-credentials'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type * as dbActual from '@/lib/db'
import type { AuthVariables } from '@/middleware/auth'
import type { Context, Next } from 'hono'

// Revocation has its own suite; these tokens are never revoked.
useHeldAccounts({ handOut: async (_sessionId, given) => given })
useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })

type Doc = Record<string, unknown>

const pending: Doc[] = []
const saved: Doc[] = []

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return (value as Doc[]).some((either) => matches(doc, either))
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('$exists' in value) return (doc[key] !== undefined) === value.$exists
      if ('$gt' in value) return (doc[key] as Date) > (value.$gt as Date)
      if ('$in' in value) return (value.$in as unknown[]).includes(doc[key])
      if ('$ne' in value) return String(doc[key]) !== String(value.$ne)
    }

    if (value instanceof Date) return (doc[key] as Date | undefined)?.getTime() === value.getTime()

    if (value instanceof ObjectId) return String(doc[key]) === value.toHexString()

    return doc[key] === value
  })
}

function collection(rows: Doc[]) {
  return {
    insertOne: (doc: Doc) => {
      rows.push(doc)

      return Promise.resolve({ acknowledged: true })
    },
    findOne: (filter: Doc) => Promise.resolve(rows.find((doc) => matches(doc, filter)) ?? null),
    find: (filter: Doc) => ({
      toArray: () => Promise.resolve(rows.filter((doc) => matches(doc, filter))),
    }),
    countDocuments: (filter: Doc) =>
      Promise.resolve(rows.filter((doc) => matches(doc, filter)).length),
    findOneAndDelete: (filter: Doc) => {
      const index = rows.findIndex((doc) => matches(doc, filter))

      return Promise.resolve(index < 0 ? null : rows.splice(index, 1)[0])
    },
    findOneAndUpdate: (
      filter: Doc,
      update: { $set: Doc; $setOnInsert?: Doc },
      options?: { upsert?: boolean },
    ) => {
      const doc = rows.find((row) => matches(row, filter))

      if (doc) Object.assign(doc, update.$set)
      else if (options?.upsert) rows.push({ ...filter, ...update.$setOnInsert, ...update.$set })

      return Promise.resolve(doc ?? null)
    },
    updateOne: (filter: Doc, update: { $unset: Doc }) => {
      const doc = rows.find((row) => matches(row, filter))

      for (const key of Object.keys(update.$unset)) if (doc) delete doc[key]

      return Promise.resolve({ matchedCount: doc ? 1 : 0 })
    },
    deleteOne: (filter: Doc) => {
      const index = rows.findIndex((doc) => matches(doc, filter))

      if (index >= 0) rows.splice(index, 1)

      return Promise.resolve({ deletedCount: index < 0 ? 0 : 1 })
    },
  }
}

const fakeSeal = (plaintext: string) => ({ plaintext }) as unknown as EncryptedSecret

// TEAM has its own Google OAuth client unless a test clears it; everyone but
// 'outsider' is a member.
const TEAM = new ObjectId().toHexString()
const TEAM_B = new ObjectId().toHexString()
const TEAM_B_CLIENT = {
  clientId: 'b.apps.googleusercontent.com',
  encryptedClientSecret: fakeSeal('b-secret'),
}
let teamClient: { clientId: string; encryptedClientSecret: EncryptedSecret } | null = null

useModels({
  personalCredentialPendingOAuth: () => collection(pending),
  personalCredentials: () => collection(saved),
  teamByosBindings: () => ({
    findOne: (filter: { _id: ObjectId }) => {
      const client = { [TEAM]: teamClient, [TEAM_B]: TEAM_B_CLIENT }[filter._id.toHexString()]

      return Promise.resolve(client ? { googleOAuthClient: client } : null)
    },
  }),
})
// Members removed while their authorization was in flight.
const removed = new Set<string>()

useIdentity({
  getTeamMembership: (userId: string, teamId: string) =>
    Promise.resolve(
      (teamId === TEAM || teamId === TEAM_B) && userId !== 'outsider' && !removed.has(userId)
        ? { role: 'MEMBER', team: { id: teamId, name: teamId === TEAM ? 'Acme' : 'Beta' } }
        : null,
    ),
})
const fakeOpen = (envelope: EncryptedSecret) =>
  (envelope as unknown as { plaintext: string }).plaintext

useByosSecrets({
  encryptGithubSecret: fakeSeal,
  decryptGithubSecret: fakeOpen,
  decryptGoogleOAuthClientSecret: fakeOpen,
  encryptLinearSecret: fakeSeal,
  decryptLinearSecret: fakeOpen,
})
// The signed-in member is whoever the test names in x-test-user.
useAuthMiddleware({
  requireAuth: async (c: Context<{ Variables: AuthVariables }>, next: Next) => {
    c.set('userId', c.req.header('x-test-user') ?? '')
    await next()
  },
})

const saveConfig = {
  github: { ...config.byos.github },
  linear: { ...config.byos.linear },
  publicBackendUrl: config.agent.publicBackendUrl,
}

// As in production: GitHub's install redirect is a desktop deep link, so the
// callback has to come from the backend's public URL, not the setup redirect.
Object.assign(config.agent, { publicBackendUrl: 'https://api.nuphos.test/' })

Object.assign(config.byos.github, {
  clientId: 'Iv1.client',
  clientSecret: 'gh-secret',
  setupRedirect: 'nuphos://github-callback',
  encryptionKey: 'k',
})
Object.assign(config.byos.linear, {
  clientId: 'lin-client',
  clientSecret: 'lin-secret',
  setupRedirect: 'https://elsewhere.test/linear-app/setup',
  encryptionKey: 'k',
})
afterAll(() => {
  Object.assign(config.byos.github, saveConfig.github)
  Object.assign(config.byos.linear, saveConfig.linear)
  Object.assign(config.agent, { publicBackendUrl: saveConfig.publicBackendUrl })
})

// Each provider's token exchange and identity lookup, answered for the approver.
const fetchSpy = spyOn(globalThis, 'fetch')
const revoked: string[] = []
// Google's answer to a revoke; 200 unless a test says otherwise.
let revokeAnswer: () => Response | Promise<Response> = () => new Response(null, { status: 200 })
let googleTokenRequest: URLSearchParams | null = null

afterAll(() => fetchSpy.mockRestore())
fetchSpy.mockImplementation(((input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)

  if (url.includes('github.com/login/oauth/access_token'))
    return Promise.resolve(
      Response.json({ access_token: 'ghu_v', refresh_token: 'ghr_v', expires_in: 28_800 }),
    )
  if (url.endsWith('/user')) return Promise.resolve(Response.json({ id: 9, login: 'victim' }))
  if (url.includes('linear.app/oauth/token'))
    return Promise.resolve(Response.json({ access_token: 'lin_v', expires_in: 3600 }))
  if (url.includes('linear.app/graphql'))
    return Promise.resolve(
      Response.json({
        data: {
          viewer: { id: 'u9', name: 'victim' },
          organization: { id: 'org-1', name: 'Acme', urlKey: 'acme' },
        },
      }),
    )

  if (url.includes('oauth2.googleapis.com/token')) {
    googleTokenRequest = new URLSearchParams((init?.body as string | undefined) ?? '')

    return Promise.resolve(
      Response.json({ access_token: 'ya29_v', refresh_token: 'g_refresh', expires_in: 3599 }),
    )
  }
  if (url.includes('googleapis.com/oauth2/v2/userinfo'))
    return Promise.resolve(Response.json(googleUser))
  if (url.includes('oauth2.googleapis.com/revoke')) {
    const token = new URLSearchParams((init?.body as string | undefined) ?? '').get('token') ?? ''

    return Promise.resolve(revokeAnswer()).then((answer) => {
      if (answer.ok) revoked.push(token)

      return answer
    })
  }

  return Promise.reject(new Error(`unexpected fetch ${url}`))
}) as typeof fetch)

const app = new Hono<{ Variables: AuthVariables }>()

app.onError((error, c) =>
  error instanceof AppError
    ? c.json({ code: error.code }, error.status as 400)
    : c.json({ code: 'internal' }, 500),
)
app.route('/personal-credentials', personalCredentialRoutes)

function requestStart(provider: string, userId: string, teamId: string | null = TEAM) {
  return app.request(`/personal-credentials/${provider}/start`, {
    method: 'POST',
    headers: { 'x-test-user': userId, 'content-type': 'application/json' },
    body: JSON.stringify(teamId ? { teamId } : {}),
  })
}

async function start(provider: string, userId: string, teamId = TEAM): Promise<string> {
  const res = await requestStart(provider, userId, teamId)

  expect(res.status).toBe(200)
  const { state, authorizeUrl } = (await res.json()) as { state: string; authorizeUrl: string }

  expect(new URL(authorizeUrl).searchParams.get('redirect_uri')).toBe(
    `https://api.nuphos.test/personal-credentials/${provider}/callback`,
  )

  return state
}

/** Follows the provider redirect and returns the deep link the callback page opens. */
async function callback(provider: string, state: string): Promise<URL> {
  const res = await app.request(
    `/personal-credentials/${provider}/callback?state=${state}&code=provider-code`,
  )
  const html = await res.text()
  const href = /location\.href = "([^"]+)"/u.exec(html)?.[1] ?? ''

  return new URL(JSON.parse(`"${href}"`) as string)
}

function complete(provider: string, userId: string, state: string, code: string) {
  return app.request(`/personal-credentials/${provider}/complete`, {
    method: 'POST',
    headers: { 'x-test-user': userId, 'content-type': 'application/json' },
    body: JSON.stringify({ state, code }),
  })
}

let googleUser = { id: 'g9', email: 'victim' }

beforeEach(() => {
  googleUser = { id: 'g9', email: 'victim' }
  pending.length = 0
  saved.length = 0
  revoked.length = 0
  revokeAnswer = () => new Response(null, { status: 200 })
  removed.clear()
  googleTokenRequest = null
  teamClient = {
    clientId: 'team.apps.googleusercontent.com',
    encryptedClientSecret: fakeSeal('team-secret'),
  }
})

describe.each(['github', 'linear', 'gmail', 'google-drive', 'google-calendar'])(
  '%s Personal Credential OAuth',
  (provider) => {
    test('the starter claims the staged grant with the callback code', async () => {
      const state = await start(provider, 'alice')
      const link = await callback(provider, state)

      expect(link.protocol).toBe('nuphos:')
      expect(saved).toHaveLength(0)
      const res = await complete(provider, 'alice', state, link.searchParams.get('code') ?? '')

      expect(res.status).toBe(200)
      expect(saved).toMatchObject([{ userId: 'alice', provider, login: 'victim' }])
    })

    test('another member cannot claim a grant someone else started', async () => {
      const state = await start(provider, 'attacker')
      const link = await callback(provider, state)
      const code = link.searchParams.get('code') ?? ''

      // The victim's app holds the code but did not start the flow.
      expect((await complete(provider, 'victim', state, code)).status).toBe(404)
      // The starter never receives the code, and guessing it fails.
      expect((await complete(provider, 'attacker', state, 'guessed')).status).toBe(404)
      expect(saved).toHaveLength(0)
    })

    test('a refusal from the provider carries the state of its request', async () => {
      const state = await start(provider, 'alice')
      const res = await app.request(
        `/personal-credentials/${provider}/callback?state=${state}&error=access_denied`,
      )
      const href = /location\.href = "([^"]+)"/u.exec(await res.text())?.[1] ?? ''
      const link = new URL(JSON.parse(`"${href}"`) as string)

      expect(link.searchParams.get('error')).toBe('access_denied')
      expect(link.searchParams.get('state')).toBe(state)
    })

    test('a claim and a callback are single-use', async () => {
      const state = await start(provider, 'alice')
      const link = await callback(provider, state)
      const code = link.searchParams.get('code') ?? ''

      expect((await callback(provider, state)).searchParams.get('error')).toBe('invalid_state')
      expect((await complete(provider, 'alice', state, code)).status).toBe(200)
      expect((await complete(provider, 'alice', state, code)).status).toBe(404)
    })

    test('an expired request or staged grant is refused', async () => {
      const state = await start(provider, 'alice')

      pending[0]!.expiresAt = new Date(Date.now() - 1000)
      expect((await callback(provider, state)).searchParams.get('error')).toBe('invalid_state')

      const fresh = await start(provider, 'alice')
      const code = (await callback(provider, fresh)).searchParams.get('code') ?? ''

      pending.find((doc) => doc._id === fresh)!.expiresAt = new Date(Date.now() - 1000)
      expect((await complete(provider, 'alice', fresh, code)).status).toBe(404)
      expect(saved).toHaveLength(0)
    })
  },
)

describe('Google Personal Credentials', () => {
  test('each provider asks Google for account selection, consent and offline access to its scopes', async () => {
    for (const [provider, scope] of [
      [
        'gmail',
        'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.settings.basic https://www.googleapis.com/auth/contacts.readonly',
      ],
      ['google-drive', 'https://www.googleapis.com/auth/drive'],
      ['google-calendar', 'https://www.googleapis.com/auth/calendar.events'],
    ] as const) {
      const res = await requestStart(provider, 'alice')
      const url = new URL(((await res.json()) as { authorizeUrl: string }).authorizeUrl)
      const prompts = url.searchParams.get('prompt')?.split(' ')

      expect(prompts).toContain('select_account')
      expect(prompts).toContain('consent')
      expect(url.searchParams.get('client_id')).toBe('team.apps.googleusercontent.com')
      expect(url.searchParams.get('scope')).toBe(`openid email ${scope}`)
      expect(url.searchParams.get('access_type')).toBe('offline')
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    }
  })

  test('the code is exchanged with the team’s client and the grant records the team', async () => {
    const state = await start('gmail', 'alice')
    const link = await callback('gmail', state)

    expect(googleTokenRequest?.get('client_id')).toBe('team.apps.googleusercontent.com')
    expect(googleTokenRequest?.get('client_secret')).toBe('team-secret')
    expect(
      (await complete('gmail', 'alice', state, link.searchParams.get('code') ?? '')).status,
    ).toBe(200)
    expect(saved).toMatchObject([
      { userId: 'alice', provider: 'gmail', teamId: TEAM, workspaceName: 'Acme' },
    ])
  })

  test('a second Google account is added beside the first, and reconnecting one replaces only it', async () => {
    const connect = async (account: { id: string; email: string }) => {
      googleUser = account
      const state = await start('gmail', 'alice')
      const link = await callback('gmail', state)

      return complete('gmail', 'alice', state, link.searchParams.get('code') ?? '')
    }
    const a = (await (await connect({ id: 'ga', email: 'a@example.com' })).json()) as { id: string }
    const b = (await (await connect({ id: 'gb', email: 'b@example.com' })).json()) as { id: string }

    expect(a.id).not.toBe(b.id)
    expect(saved.map((doc) => doc.login)).toEqual(['a@example.com', 'b@example.com'])
    const again = (await (await connect({ id: 'ga', email: 'a@example.com' })).json()) as {
      id: string
    }

    expect(again.id).toBe(a.id)
    expect(saved).toHaveLength(2)
    const listed = await app.request('/personal-credentials', {
      headers: { 'x-test-user': 'alice' },
    })

    expect(
      ((await listed.json()) as { credentials: { id: string }[] }).credentials.map((c) => c.id),
    ).toEqual([a.id, b.id])
  })

  test('disconnecting one of two accounts needs its id and leaves the other working', async () => {
    const a = googleGrant('alice', 'gmail', 'mail-a')
    const b = {
      ...googleGrant('alice', 'gmail', 'mail-b'),
      providerUserId: 'alice-b',
      login: 'b@example.com',
    }

    saved.push(a, b)
    expect((await disconnect('gmail')).status).toBe(409)
    expect(saved).toHaveLength(2)
    const res = await app.request(
      `/personal-credentials/gmail?teamId=${TEAM}&connectionId=${(a._id as ObjectId).toHexString()}`,
      { method: 'DELETE', headers: { 'x-test-user': 'alice' } },
    )

    expect(res.status).toBe(204)
    expect(saved).toEqual([b])
    expect(revoked).toHaveLength(1)
    const bad = await app.request(`/personal-credentials/gmail?teamId=${TEAM}&connectionId=nope`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'alice' },
    })

    expect(bad.status).toBe(404)
    expect(saved).toEqual([b])
  })

  test('a member removed before approving is refused, and nothing is stored', async () => {
    const state = await start('gmail', 'alice')

    removed.add('alice')
    const link = await callback('gmail', state)

    expect(link.searchParams.get('error')).toBe('forbidden')
    // The return names its sign-in, so the app can tell it from an unrelated one.
    expect(link.searchParams.get('state')).toBe(state)
    // Refused before the exchange, so the code was never traded for a grant.
    expect(googleTokenRequest).toBeNull()
    expect(saved).toHaveLength(0)
  })

  test('connecting needs a team the member belongs to, with a client', async () => {
    const code = async (res: Response) => ((await res.json()) as { code: string }).code

    expect((await requestStart('gmail', 'alice', null)).status).toBe(403)
    expect((await requestStart('gmail', 'outsider')).status).toBe(403)
    teamClient = null
    const res = await requestStart('google-drive', 'alice')

    expect(res.status).toBe(409)
    expect(await code(res)).toBe('google_oauth_client_not_configured')
    expect(pending).toHaveLength(0)
  })

  test('a member of two teams keeps a grant per team, each from that team’s client', async () => {
    for (const [teamId, clientId] of [
      [TEAM, 'team.apps.googleusercontent.com'],
      [TEAM_B, 'b.apps.googleusercontent.com'],
    ]) {
      const state = await start('gmail', 'alice', teamId)
      const link = await callback('gmail', state)

      expect(googleTokenRequest?.get('client_id')).toBe(clientId)
      expect(
        (await complete('gmail', 'alice', state, link.searchParams.get('code') ?? '')).status,
      ).toBe(200)
    }
    expect(saved).toMatchObject([
      { provider: 'gmail', teamId: TEAM, workspaceName: 'Acme' },
      { provider: 'gmail', teamId: TEAM_B, workspaceName: 'Beta' },
    ])
    expect(revoked).toHaveLength(0)
    expect((await disconnect('gmail', TEAM)).status).toBe(204)
    expect(saved).toMatchObject([{ teamId: TEAM_B }])
    expect(revoked).toHaveLength(1)
  })

  test('disconnecting revokes at Google only once no Google grant remains', async () => {
    saved.push(googleGrant('alice', 'gmail', 'mail'), googleGrant('alice', 'google-drive', 'drive'))
    expect((await disconnect('gmail')).status).toBe(204)
    expect(revoked).toHaveLength(0)
    expect((await disconnect('google-drive')).status).toBe(204)
    expect(revoked).toHaveLength(1)
  })

  test('disconnecting revokes the refresh token, which outlives the access token', async () => {
    saved.push(googleGrant('alice', 'gmail', 'mail'))
    expect((await disconnect('gmail')).status).toBe(204)
    expect(revoked).toEqual(['mail-refresh'])
    expect(saved).toHaveLength(0)
  })

  test('when Google cannot confirm, disconnecting fails and keeps the grant to retry', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      saved.push(googleGrant('alice', 'gmail', 'mail'))
      revokeAnswer = () => new Response(null, { status: 503 })

      const res = await disconnect('gmail')

      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({ code: 'google_revoke_failed' })
      expect(saved).toMatchObject([{ provider: 'gmail', userId: 'alice' }])

      revokeAnswer = () => new Response(null, { status: 200 })
      expect((await disconnect('gmail')).status).toBe(204)
      expect(revoked).toEqual(['mail-refresh'])
      expect(saved).toHaveLength(0)
    } finally {
      logged.mockRestore()
    }
  })

  test('a grant waiting on Google stays visible, and is not brought back after the team ended it', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      saved.push(googleGrant('alice', 'gmail', 'mail'))
      const answer = Promise.withResolvers<Response>()

      revokeAnswer = () => answer.promise
      const res = disconnect('gmail')

      while (!saved[0]?.revokeStartedAt) await Bun.sleep(1)
      // The team replaces its client meanwhile, which finds this grant and ends it.
      saved.length = 0
      answer.resolve(new Response(null, { status: 503 }))

      expect((await res).status).toBe(502)
      expect(saved).toHaveLength(0)
    } finally {
      logged.mockRestore()
    }
  })

  test('a failed revoke clears its mark, so the grant counts again', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      saved.push(googleGrant('alice', 'gmail', 'mail'))
      revokeAnswer = () => new Response(null, { status: 503 })

      expect((await disconnect('gmail')).status).toBe(502)
      expect(saved[0]?.revokeStartedAt).toBeUndefined()
    } finally {
      logged.mockRestore()
    }
  })

  test('a token refresh while Google answers does not keep the revoked grant', async () => {
    saved.push(googleGrant('alice', 'gmail', 'mail'))
    const answer = Promise.withResolvers<Response>()

    revokeAnswer = () => answer.promise
    const res = disconnect('gmail')

    while (!saved[0]?.revokeStartedAt) await Bun.sleep(1)
    // An agent refreshes the access token meanwhile, which moves updatedAt.
    saved[0].updatedAt = new Date(Date.now() + 1000)
    answer.resolve(new Response(null, { status: 200 }))

    expect((await res).status).toBe(204)
    expect(saved).toHaveLength(0)
  })

  test('a failed revoke clears its mark even after a token refresh', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      saved.push(googleGrant('alice', 'gmail', 'mail'))
      const answer = Promise.withResolvers<Response>()

      revokeAnswer = () => answer.promise
      const res = disconnect('gmail')

      while (!saved[0]?.revokeStartedAt) await Bun.sleep(1)
      saved[0].updatedAt = new Date(Date.now() + 1000)
      answer.resolve(new Response(null, { status: 503 }))

      expect((await res).status).toBe(502)
      expect(saved).toHaveLength(1)
      expect(saved[0].revokeStartedAt).toBeUndefined()
    } finally {
      logged.mockRestore()
    }
  })

  test('a reconnect while Google answers keeps the new grant', async () => {
    saved.push(googleGrant('alice', 'gmail', 'mail'))
    const answer = Promise.withResolvers<Response>()

    revokeAnswer = () => answer.promise
    const res = disconnect('gmail')

    while (!saved[0]?.revokeStartedAt) await Bun.sleep(1)
    // Reconnecting the same account replaces the grant and clears the mark.
    delete saved[0].revokeStartedAt
    saved[0].updatedAt = new Date(Date.now() + 1000)
    answer.resolve(new Response(null, { status: 200 }))

    expect((await res).status).toBe(204)
    expect(saved).toHaveLength(1)
  })

  test('a token Google no longer knows counts as revoked', async () => {
    saved.push(googleGrant('alice', 'gmail', 'mail'))
    revokeAnswer = () => Response.json({ error: 'invalid_token' }, { status: 400 })

    expect((await disconnect('gmail')).status).toBe(204)
    expect(saved).toHaveLength(0)
  })

  test('account deletion removes every other grant, then reports the one Google did not end', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      saved.push(googleGrant('alice', 'gmail', 'mail'), {
        ...googleGrant('alice', 'github', 'gh'),
        teamId: undefined,
      })
      revokeAnswer = () => new Response(null, { status: 503 })

      await expect(deleteAllPersonalCredentials('alice')).rejects.toMatchObject({
        code: 'google_revoke_failed',
      })
      expect(saved).toMatchObject([{ provider: 'gmail' }])

      revokeAnswer = () => new Response(null, { status: 200 })
      await deleteAllPersonalCredentials('alice')
      expect(saved).toHaveLength(0)
    } finally {
      logged.mockRestore()
    }
  })
})

const disconnect = (provider: string, teamId = TEAM) =>
  app.request(`/personal-credentials/${provider}?teamId=${teamId}`, {
    method: 'DELETE',
    headers: { 'x-test-user': 'alice' },
  })

function googleGrant(userId: string, provider: string, token: string): Doc {
  return {
    _id: new ObjectId(),
    userId,
    provider,
    providerUserId: userId,
    login: `${userId}@example.com`,
    teamId: TEAM,
    encryptedAccessToken: fakeSeal(token),
    encryptedRefreshToken: fakeSeal(`${token}-refresh`),
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

/** A turn in conv-1, owned by `owner`. */
const turn = (actor: string, humanTurn: boolean, teamId = TEAM) =>
  mintPreviewMcpToken({
    userId: actor,
    conversationOwnerUserId: 'owner',
    sessionId: 'conv-1',
    teamId,
    apiOrigin: 'https://backend.test',
    humanTurn,
  })

// conv-1's selection, as the conversation document stores it.
let conversation: { userId: string; credentialAccess?: Doc } | null = null

useAgentDb({ getConversationBySessionId: async () => conversation })

describe('Google token handout', () => {
  const handout = new Hono()

  handout.onError((error, c) =>
    error instanceof AppError
      ? c.json({ code: error.code }, error.status as 400)
      : c.json({ code: 'internal' }, 500),
  )
  handout.route('/personal-credentials', personalCredentialTokenRoutes)

  const fetchToken = (provider: string, token?: string) =>
    handout.request(`/personal-credentials/${provider}/token`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })

  beforeEach(() => {
    saved.push(
      googleGrant('owner', 'gmail', 'owner-mail'),
      googleGrant('teammate', 'gmail', 'teammate-mail'),
    )
    conversation = {
      userId: 'owner',
      credentialAccess: { personalCredentialIds: ['gmail', 'google-drive'] },
    }
  })

  test('nothing without the conversation’s selection', async () => {
    conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: ['github'] } }
    const res = await fetchToken('gmail', await turn('owner', true))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_selected' })
    conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: [] } }
    expect((await fetchToken('gmail', await turn('owner', true))).status).toBe(403)
  })

  test('as for connectors, a conversation with no list keeps its reach', async () => {
    for (const stored of [{ userId: 'owner' }, { userId: 'owner', credentialAccess: {} }]) {
      conversation = stored
      expect((await fetchToken('gmail', await turn('owner', true))).status).toBe(200)
    }
  })

  test('the owner’s own and automated turns get the owner’s token', async () => {
    for (const humanTurn of [true, false]) {
      const res = await fetchToken('gmail', await turn('owner', humanTurn))

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ token: 'owner-mail', login: 'owner@example.com' })
    }
  })

  test('a turn acting for anyone but the owner gets no token, even one not sent as their message', async () => {
    const res = await fetchToken('gmail', await turn('teammate', false))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_owner_only' })
  })

  test('each team’s conversations get that team’s grant', async () => {
    saved.push({ ...googleGrant('owner', 'gmail', 'owner-mail-b'), teamId: TEAM_B })
    const res = await fetchToken('gmail', await turn('owner', true, TEAM_B))

    expect(await res.json()).toMatchObject({ token: 'owner-mail-b' })
  })

  test('a teammate’s message in someone else’s session gets no token', async () => {
    const res = await fetchToken('gmail', await turn('teammate', true))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_owner_only' })
  })

  test('409 when the team has no Google OAuth client', async () => {
    teamClient = null
    const res = await fetchToken('gmail', await turn('owner', true))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'google_oauth_client_not_configured' })
  })

  test('404 when the member has not connected the provider', async () => {
    const res = await fetchToken('google-drive', await turn('owner', true))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_connected' })
  })

  describe('a member with two Gmail accounts', () => {
    const accounts = () => {
      const a = saved.find((doc) => doc.userId === 'owner')!
      const b = {
        ...googleGrant('owner', 'gmail', 'mail-b'),
        providerUserId: 'owner-b',
        login: 'b@example.com',
      }

      saved.push(b)

      return { a, b }
    }
    const ref = (doc: Doc) => (doc._id as ObjectId).toHexString()
    const named = async (id: string) =>
      handout.request(`/personal-credentials/gmail/token?connectionId=${id}`, {
        headers: { Authorization: `Bearer ${await turn('owner', true)}` },
      })

    test('a selection that ticks only the provider reaches every account, and still asks which', async () => {
      const { a, b } = accounts()

      // The provider is ticked, so every account of it counts.
      expect(await (await named(ref(a))).json()).toMatchObject({ token: 'owner-mail' })
      expect(await (await named(ref(b))).json()).toMatchObject({ token: 'mail-b' })

      const none = await fetchToken('gmail', await turn('owner', true))

      expect(none.status).toBe(409)
      expect(await none.json()).toEqual({ code: 'personal_credential_account_required' })
    })

    test('another member’s account id is refused, never used', async () => {
      accounts()
      const res = await named(ref(saved.find((doc) => doc.userId === 'teammate')!))

      expect(res.status).toBe(404)
    })
  })

  test('only conversation tokens, and only Google providers', async () => {
    expect((await fetchToken('gmail')).status).toBe(403)
    expect((await fetchToken('dropbox', await turn('owner', true))).status).toBe(404)
  })
})

describe('GitHub and Linear handout without a team binding', () => {
  const handout = new Hono()

  handout.onError((error, c) =>
    error instanceof AppError
      ? c.json({ code: error.code }, error.status as 400)
      : c.json({ code: 'internal' }, 500),
  )
  handout.route('/personal-credentials', personalCredentialTokenRoutes)

  const fetchToken = (provider: string, token: string) =>
    handout.request(`/personal-credentials/${provider}/token`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  const grant = (userId: string, provider: string, token: string): Doc => ({
    userId,
    provider,
    login: `${userId}-${provider}`,
    encryptedAccessToken: fakeSeal(token),
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  beforeEach(() => {
    saved.push(
      grant('owner', 'github', 'owner-gh'),
      grant('owner', 'linear', 'owner-lin'),
      grant('teammate', 'github', 'teammate-gh'),
    )
    conversation = {
      userId: 'owner',
      credentialAccess: { personalCredentialIds: ['github', 'linear'] },
    }
  })

  test('the owner gets their own token once the conversation selected it', async () => {
    for (const [provider, token] of [
      ['github', 'owner-gh'],
      ['linear', 'owner-lin'],
    ] as const) {
      const res = await fetchToken(provider, await turn('owner', true))

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ token, login: `owner-${provider}` })
    }
  })

  test('a teammate’s message in the owner’s conversation gets nothing, not even their own', async () => {
    const res = await fetchToken('github', await turn('teammate', true))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_owner_only' })
  })

  test('a turn acting for anyone but the owner gets neither the owner’s grant nor the actor’s', async () => {
    const res = await fetchToken('github', await turn('teammate', false))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_owner_only' })
  })

  test('nothing without the conversation’s selection', async () => {
    conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: ['linear'] } }
    expect((await fetchToken('github', await turn('owner', true))).status).toBe(403)
    conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: [] } }
    expect((await fetchToken('linear', await turn('owner', true))).status).toBe(403)
  })

  test('as for connectors, a conversation with no list keeps its reach', async () => {
    conversation = { userId: 'owner', credentialAccess: {} }
    expect((await fetchToken('linear', await turn('owner', true))).status).toBe(200)
  })

  test('a conversation owned by someone else never hands out the token’s owner grant', async () => {
    conversation = { userId: 'teammate', credentialAccess: { personalCredentialIds: ['github'] } }
    const res = await fetchToken('github', await turn('owner', true))

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_selected' })
  })

  test('an exchanged token gets none', async () => {
    const limited = await mintPreviewMcpToken({
      userId: 'owner',
      conversationOwnerUserId: 'owner',
      sessionId: 'conv-1',
      teamId: TEAM,
      apiOrigin: 'https://backend.test',
      humanTurn: true,
      credentialLimit: { github: ['1'] },
    })

    expect((await fetchToken('github', limited)).status).toBe(403)
  })

  test('404 when the owner has not connected that provider', async () => {
    saved.splice(0, saved.length, grant('owner', 'linear', 'owner-lin'))
    const res = await fetchToken('github', await turn('owner', true))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_connected' })
  })
})

// #8110: signing in again selects nothing new, so no selection save answers the open question.
describe('signing in with an open question for a selected account', () => {
  const request = {
    id: 'q-own',
    category: 'integration',
    question: 'Use your own GitHub?',
    credentials: [{ provider: 'personal', id: 'github' }],
    askedAt: new Date(),
    status: 'open',
  }
  const asking = {
    sessionId: 'conv-1',
    userId: 'alice',
    teamId: TEAM,
    credentialAccess: { personalCredentialIds: ['github'] },
    inputRequests: [request],
  }

  useDb({
    db: (() => ({
      collection: () => ({
        find: () => ({ toArray: () => Promise.resolve([asking]) }),
        findOne: () => Promise.resolve(asking),
        distinct: () => Promise.resolve([]),
        updateOne: () => {
          request.status = 'answered'

          return Promise.resolve({ matchedCount: 1 })
        },
      }),
    })) as unknown as typeof dbActual.db,
  })
  useConversationTurn({
    startConversationTurn: () =>
      Promise.resolve({ status: 'started' as const, run: Promise.resolve(undefined) }),
  })

  test('the question is closed by the time the sign-in returns', async () => {
    conversation = asking
    const state = await start('github', 'alice')
    const link = await callback('github', state)

    expect(request.status).toBe('open')
    const res = await complete('github', 'alice', state, link.searchParams.get('code') ?? '')

    expect(res.status).toBe(200)
    expect(request.status).toBe('answered')
  })
})
