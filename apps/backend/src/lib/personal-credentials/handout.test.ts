import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { GithubApiError } from '@/lib/byos/github-http'
import { LinearApiError } from '@/lib/byos/linear-http'
import * as linearOauth from '@/lib/byos/linear-oauth'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'
import { usePersonalCredentialsGithub } from '@/lib/test/doubles/personal-credentials-github'

import { chooseCredential } from './choose'
import { ownPersonalCredentialOptions, personalGoogleToken } from './handout'
import { personalGithubToken, personalLinearToken } from './team-handout'

import type { ProviderTokens } from './github'
import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { PersonalCredential } from '@/models'

let rows: PersonalCredential[] = []
let visibleInstallations: number[] = []
let refreshResult: () => Promise<ProviderTokens>

const matches = (row: PersonalCredential, filter: Record<string, unknown>) =>
  Object.entries(filter).every(([key, value]) => {
    const actual = (row as Record<string, unknown>)[key]

    if (value instanceof ObjectId || value instanceof Date) return String(actual) === String(value)

    return actual === value
  })

const TEAM = new ObjectId().toHexString()
let teamClient: { clientId: string; encryptedClientSecret: EncryptedSecret } | null = null

useModels({
  teamByosBindings: () =>
    ({
      findOne: (filter: { _id: ObjectId }) =>
        Promise.resolve(
          filter._id.toHexString() === TEAM && teamClient
            ? { googleOAuthClient: teamClient }
            : null,
        ),
    }) as never,
  personalCredentials: () =>
    ({
      findOne: (filter: Record<string, unknown>) =>
        Promise.resolve(rows.find((row) => matches(row, filter)) ?? null),
      find: (filter: Record<string, unknown>) => ({
        toArray: () => Promise.resolve(rows.filter((row) => matches(row, filter))),
      }),
      updateOne: (
        filter: Record<string, unknown>,
        update: { $set: Partial<PersonalCredential> },
      ) => {
        rows = rows.map((row) => (matches(row, filter) ? { ...row, ...update.$set } : row))

        return Promise.resolve({})
      },
    }) as never,
})
const fakeSeal = (plaintext: string) => ({ plaintext }) as unknown as EncryptedSecret
const fakeOpen = (envelope: EncryptedSecret) =>
  (envelope as unknown as { plaintext: string }).plaintext

useByosSecrets({
  encryptGithubSecret: fakeSeal,
  decryptGithubSecret: fakeOpen,
  decryptGoogleOAuthClientSecret: fakeOpen,
  encryptLinearSecret: fakeSeal,
  decryptLinearSecret: fakeOpen,
})
usePersonalCredentialsGithub({
  githubUserInstallationIds: () => Promise.resolve(visibleInstallations),
  refreshGithubToken: () => refreshResult(),
})

const sealed = fakeSeal

function credential(overrides: Partial<PersonalCredential>): PersonalCredential {
  const now = new Date()

  return {
    _id: new ObjectId(),
    userId: 'user-1',
    provider: 'github',
    providerUserId: '42',
    login: 'octocat',
    encryptedAccessToken: sealed('ghu_access'),
    encryptedRefreshToken: sealed('ghr_refresh'),
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

const reconnect = { status: 409, code: 'personal_credential_reconnect_required' }
const unavailable = { status: 503, code: 'personal_credential_refresh_unavailable' }
const notConfigured = { status: 501, code: 'personal_credential_not_configured' }

const savedClients = { github: { ...config.byos.github }, linear: { ...config.byos.linear } }
const linearRefresh = spyOn(linearOauth, 'refreshTokens')

/** Configure (or remove) the OAuth clients the server refreshes member tokens with. */
function setRefreshClients(configured: boolean) {
  Object.assign(config.byos.github, {
    clientId: configured ? 'Iv1.test' : '',
    clientSecret: configured ? 'github-secret' : '',
  })
  Object.assign(config.byos.linear, {
    clientId: configured ? 'linear-client' : '',
    clientSecret: configured ? 'linear-secret' : '',
  })
}

afterAll(() => {
  Object.assign(config.byos.github, savedClients.github)
  Object.assign(config.byos.linear, savedClients.linear)
  linearRefresh.mockRestore()
})

const linearLogin = (name: string, overrides: Partial<PersonalCredential> = {}) =>
  credential({
    provider: 'linear',
    providerUserId: name,
    login: name,
    workspaceId: 'org-1',
    encryptedAccessToken: sealed(`lin_${name}`),
    ...overrides,
  })

beforeEach(() => {
  rows = []
  visibleInstallations = []
  refreshResult = () => Promise.reject(new Error('unexpected refresh'))
  setRefreshClients(true)
  linearRefresh.mockClear()
  linearRefresh.mockImplementation(() => Promise.reject(new Error('unexpected refresh')))
})

describe('personalGithubToken', () => {
  test('returns the member token only for an installation they can see', async () => {
    rows = [credential({})]
    visibleInstallations = [7]

    expect(await personalGithubToken('user-1', 7)).toMatchObject({
      token: 'ghu_access',
      login: 'octocat',
    })
    expect(await personalGithubToken('user-1', 8)).toBeNull()
    expect(await personalGithubToken('user-2', 7)).toBeNull()
  })

  test('refreshes an expiring token and stores the rotated pair', async () => {
    rows = [credential({ userId: 'user-3', accessTokenExpiresAt: new Date(Date.now() + 60_000) })]
    visibleInstallations = [7]
    const expiresAt = new Date(Date.now() + 8 * 60 * 60_000)

    refreshResult = () =>
      Promise.resolve({ accessToken: 'ghu_new', refreshToken: 'ghr_new', expiresAt })

    expect(await personalGithubToken('user-3', 7)).toMatchObject({ token: 'ghu_new', expiresAt })
    expect(rows[0]?.encryptedAccessToken).toEqual(sealed('ghu_new'))
    expect(rows[0]?.encryptedRefreshToken).toEqual(sealed('ghr_new'))
  })

  test('a transient refresh failure fails the call and keeps the grant unflagged', async () => {
    rows = [credential({ userId: 'user-5', accessTokenExpiresAt: new Date(Date.now() - 1000) })]

    for (const error of [
      new Error('fetch failed'),
      new GithubApiError(503, 'unavailable'),
      new GithubApiError(429, 'rate limited'),
    ]) {
      refreshResult = () => Promise.reject(error)
      await expect(personalGithubToken('user-5', 7)).rejects.toMatchObject(unavailable)
    }
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reconnectRequiredAt).toBeUndefined()
  })

  test('an expired token on a server without a refresh client fails as not configured', async () => {
    setRefreshClients(false)
    rows = [credential({ userId: 'user-10', accessTokenExpiresAt: new Date(Date.now() - 1000) })]
    refreshResult = () => Promise.reject(new GithubApiError(503, 'not configured'))

    await expect(personalGithubToken('user-10', 7)).rejects.toMatchObject(notConfigured)
    expect(rows[0]?.reconnectRequiredAt).toBeUndefined()
  })

  test('flags a refused grant, keeps it, and stops calling the provider', async () => {
    rows = [credential({ userId: 'user-6', accessTokenExpiresAt: new Date(Date.now() - 1000) })]
    let calls = 0

    refreshResult = () => {
      calls += 1

      return Promise.reject(new GithubApiError(400, 'bad_refresh_token'))
    }
    await expect(personalGithubToken('user-6', 7)).rejects.toMatchObject(reconnect)
    await expect(personalGithubToken('user-6', 7)).rejects.toMatchObject(reconnect)
    expect(calls).toBe(1)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reconnectRequiredAt).toBeInstanceOf(Date)
    expect((await ownPersonalCredentialOptions('user-6', TEAM))[0]?.status).toBe(
      'reconnect_required',
    )
  })

  test('an account awaiting a reconnect yields to another that sees the installation', async () => {
    const dead = credential({ userId: 'user-8', reconnectRequiredAt: new Date() })

    rows = [dead]
    visibleInstallations = [7]
    await expect(personalGithubToken('user-8', 7)).rejects.toMatchObject(reconnect)

    rows = [dead, credential({ userId: 'user-8', providerUserId: '43', login: 'other' })]
    expect(await personalGithubToken('user-8', 7)).toMatchObject({ login: 'other' })
  })

  test('an account disconnected while its refresh failed counts as not connected', async () => {
    rows = [credential({ userId: 'user-9', accessTokenExpiresAt: new Date(Date.now() - 1000) })]
    refreshResult = () => {
      rows = []

      return Promise.reject(new GithubApiError(503, 'unavailable'))
    }

    expect(await personalGithubToken('user-9', 7)).toBeNull()
  })

  test('a dead account does not make the live one ask for connectionId', async () => {
    const dead = credential({ userId: 'user-7', reconnectRequiredAt: new Date() })
    const live = credential({ userId: 'user-7', providerUserId: '43', login: 'other' })

    expect(chooseCredential([dead, live])).toBe(live)
    expect(chooseCredential([dead])).toBeNull()
    expect(chooseCredential([dead, live], dead._id.toHexString())).toBe(dead)
  })
})

describe('personalLinearToken', () => {
  test('applies only to the workspace the member connected', async () => {
    rows = [
      credential({
        provider: 'linear',
        workspaceId: 'org-1',
        encryptedAccessToken: sealed('lin_access'),
        accessTokenExpiresAt: null,
      }),
    ]

    expect(await personalLinearToken('user-1', 'org-1')).toMatchObject({ token: 'lin_access' })
    expect(await personalLinearToken('user-1', 'org-2')).toBeNull()
  })

  test('skips a login awaiting a reconnect for a usable one of the same workspace', async () => {
    rows = [linearLogin('first', { reconnectRequiredAt: new Date() }), linearLogin('second')]

    expect(await personalLinearToken('user-1', 'org-1')).toMatchObject({ login: 'second' })
  })

  test('a workspace whose only login awaits a reconnect fails instead of using the team', async () => {
    rows = [linearLogin('first', { reconnectRequiredAt: new Date() })]

    await expect(personalLinearToken('user-1', 'org-1')).rejects.toMatchObject(reconnect)
  })

  test('a login that cannot be refreshed right now stops the call before later ones', async () => {
    rows = [
      linearLogin('first', { accessTokenExpiresAt: new Date(Date.now() - 1000) }),
      linearLogin('second'),
    ]
    linearRefresh.mockImplementation(() =>
      Promise.reject(new LinearApiError(503, 'Linear oauth/token (refresh) failed: 503')),
    )

    await expect(personalLinearToken('user-1', 'org-1')).rejects.toMatchObject(unavailable)
    expect(linearRefresh).toHaveBeenCalledTimes(1)
    expect(rows[0]?.reconnectRequiredAt).toBeUndefined()
  })

  test('an expired login on a server without a refresh client fails as not configured', async () => {
    setRefreshClients(false)
    rows = [
      linearLogin('first', { accessTokenExpiresAt: new Date(Date.now() - 1000) }),
      linearLogin('second'),
    ]

    await expect(personalLinearToken('user-1', 'org-1')).rejects.toMatchObject(notConfigured)
    expect(linearRefresh).not.toHaveBeenCalled()
  })
})

describe('ownPersonalCredentialOptions', () => {
  test('offers every own credential, Google ones only in the team that issued them', async () => {
    const other = new ObjectId().toHexString()

    rows = [
      credential({ provider: 'github', login: 'octocat' }),
      credential({ provider: 'linear', login: 'Octo Cat' }),
      credential({ provider: 'gmail', login: 'octo@example.com', teamId: TEAM }),
      credential({ provider: 'google-calendar', login: 'octo@example.com', teamId: TEAM }),
      credential({ provider: 'google-drive', login: 'octo@example.com', teamId: other }),
      credential({ userId: 'user-2', provider: 'gmail', teamId: TEAM }),
    ]

    const options = await ownPersonalCredentialOptions('user-1', TEAM)

    expect(options.map(({ provider, login, status }) => ({ provider, login, status }))).toEqual([
      { provider: 'github', login: 'octocat', status: 'connected' },
      { provider: 'linear', login: 'Octo Cat', status: 'connected' },
      { provider: 'gmail', login: 'octo@example.com', status: 'connected' },
      { provider: 'google-calendar', login: 'octo@example.com', status: 'connected' },
    ])
  })
})

describe('personalGoogleToken', () => {
  const fetchSpy = spyOn(globalThis, 'fetch')
  let answer: () => Promise<Response>
  let requested: URLSearchParams | null = null

  fetchSpy.mockImplementation(((_url: string, init?: RequestInit) => {
    requested = new URLSearchParams((init?.body as string | undefined) ?? '')

    return answer()
  }) as unknown as typeof fetch)
  afterAll(() => fetchSpy.mockRestore())
  beforeEach(() => {
    teamClient = {
      clientId: 'team.apps.googleusercontent.com',
      encryptedClientSecret: sealed('team-secret'),
    }
    requested = null
  })

  const expired = (userId: string) =>
    credential({
      userId,
      provider: 'gmail',
      teamId: TEAM,
      accessTokenExpiresAt: new Date(Date.now() - 1000),
    })

  test('only a grant issued through this team applies', async () => {
    rows = [credential({ provider: 'gmail', teamId: TEAM, encryptedAccessToken: sealed('mail') })]

    expect(await personalGoogleToken('user-1', 'gmail', TEAM)).toMatchObject({ token: 'mail' })
    expect(await personalGoogleToken('user-1', 'gmail', new ObjectId().toHexString())).toBeNull()
  })

  test('refreshes with the team’s own client and keeps the stored refresh token', async () => {
    rows = [expired('g-3')]
    answer = () => Promise.resolve(Response.json({ access_token: 'ya29_new', expires_in: 3599 }))

    expect(await personalGoogleToken('g-3', 'gmail', TEAM)).toMatchObject({ token: 'ya29_new' })
    expect(requested?.get('client_id')).toBe('team.apps.googleusercontent.com')
    expect(requested?.get('client_secret')).toBe('team-secret')
    expect(rows[0]?.encryptedRefreshToken).toEqual(sealed('ghr_refresh'))
  })

  test('flags and keeps the grant when Google answers invalid_grant', async () => {
    rows = [expired('g-1')]
    answer = () => Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }))

    expect(await personalGoogleToken('g-1', 'gmail', TEAM)).toBeNull()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reconnectRequiredAt).toBeInstanceOf(Date)
  })

  test('keeps the grant through a network error, a 5xx, a rate limit and a missing client', async () => {
    rows = [expired('g-2')]

    for (const next of [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(Response.json({ error: 'backend_error' }, { status: 503 })),
      () => Promise.resolve(Response.json({ error: 'rate_limit_exceeded' }, { status: 429 })),
    ]) {
      answer = next
      expect(await personalGoogleToken('g-2', 'gmail', TEAM)).toBeNull()
    }
    teamClient = null
    requested = null
    expect(await personalGoogleToken('g-2', 'gmail', TEAM)).toBeNull()
    expect(requested).toBeNull()
    expect(rows).toHaveLength(1)
  })
})
