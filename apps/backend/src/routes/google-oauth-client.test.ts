import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioService from '@/lib/agent/trigger-service/composio'
import { AppError } from '@/lib/errors'
import * as composioAccounts from '@/lib/personal-credentials/composio'
import { GOOGLE_PROVIDERS } from '@/lib/personal-credentials/google'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'

import { googleOAuthClientRoutes } from './google-oauth-client'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

type Grant = {
  _id: ObjectId
  teamId: string
  provider: string
  userId: string
  providerUserId?: string
  encryptedAccessToken?: EncryptedSecret
  encryptedRefreshToken?: EncryptedSecret | null
  composioAccountId?: string
}

const TEAM = new ObjectId().toHexString()
const ORIGINAL_PUBLIC_URL = config.agent.publicBackendUrl
const ORIGINAL_BACKEND_URL = config.agent.backendUrl
let doc: Record<string, unknown> | null = null
let grants: Grant[] = []
let failDelete = false

const clientId = () => (doc?.googleOAuthClient as { clientId?: string } | undefined)?.clientId

// The binding's filter as MongoDB would apply it to the one document.
function bindingMatches(filter: Record<string, unknown>): boolean {
  if (!doc) return false
  if ('googleOAuthClient.clientId' in filter)
    return clientId() === filter['googleOAuthClient.clientId']
  if ('googleOAuthClient' in filter) return clientId() === undefined

  return true
}

useModels({
  teamByosBindings: () =>
    ({
      findOne: () => Promise.resolve(doc),
      updateOne: (
        filter: Record<string, unknown>,
        update: {
          $set?: Record<string, unknown>
          $unset?: Record<string, unknown>
          $setOnInsert?: Record<string, unknown>
        },
        options?: { upsert?: boolean },
      ) => {
        const matched = bindingMatches(filter)

        if (!matched && !(options?.upsert && !doc)) {
          // An upsert that matches nothing inserts, and the binding's _id is taken.
          if (options?.upsert)
            return Promise.reject(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }))

          return Promise.resolve({ matchedCount: 0, upsertedCount: 0 })
        }
        doc = { ...(matched ? doc : update.$setOnInsert), ...update.$set }
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key]

        return Promise.resolve({ matchedCount: matched ? 1 : 0, upsertedCount: matched ? 0 : 1 })
      },
    }) as never,
  personalCredentials: () =>
    ({
      find: (filter: {
        teamId: string
        provider: { $in: string[] }
        _id?: { $nin: ObjectId[] }
      }) => ({
        toArray: () =>
          Promise.resolve(
            grants.filter(
              (g) =>
                g.teamId === filter.teamId &&
                filter.provider.$in.includes(g.provider) &&
                !filter._id?.$nin.some((id) => id.equals(g._id)),
            ),
          ),
      }),
      deleteMany: (filter: { _id: { $in: ObjectId[] } }) => {
        if (failDelete) return Promise.reject(new Error('mongo is down'))
        grants = grants.filter((g) => !filter._id.$in.some((id) => id.equals(g._id)))

        return Promise.resolve({})
      },
    }) as never,
})
useByosSecrets({
  encryptGoogleOAuthClientSecret: (plaintext: string) =>
    ({ sealed: plaintext }) as unknown as EncryptedSecret,
  decryptLinearSecret: (envelope: EncryptedSecret) =>
    (envelope as unknown as { sealed: string }).sealed,
})

const revokeSpy = spyOn(globalThis, 'fetch')
const revoked: string[] = []
let failRevoke = false
// Google's answer to a revoke; 200 unless a test says otherwise. With failOnly, only that
// token gets it.
let revokeAnswer = () => new Response(null, { status: 200 })
let failOnly: string | null = null
// While set, each revoke waits here, so two requests can be held side by side.
let gate: Promise<void> | null = null
let waiting = 0

// A Composio connection is deleted at Composio, never revoked at Google.
const composioDeleted: string[] = []
const composioDeleteSpy = spyOn(composioAccounts, 'deleteComposioAccount').mockImplementation(
  (accountId) => {
    composioDeleted.push(accountId)

    return Promise.resolve()
  },
)
const composioPaused: string[] = []
const composioPauseSpy = spyOn(
  composioService,
  'pauseComposioTriggersForAccount',
).mockImplementation((accountId, reason) => {
  composioPaused.push(`${accountId}: ${reason}`)

  return Promise.resolve()
})

afterAll(() => {
  config.agent.publicBackendUrl = ORIGINAL_PUBLIC_URL
  config.agent.backendUrl = ORIGINAL_BACKEND_URL
  revokeSpy.mockRestore()
  composioDeleteSpy.mockRestore()
  composioPauseSpy.mockRestore()
})
revokeSpy.mockImplementation(((input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)

  if (!url.includes('oauth2.googleapis.com/revoke'))
    return Promise.reject(new Error(`unexpected fetch ${url}`))
  if (failRevoke) return Promise.reject(new Error('network down'))
  const token = new URLSearchParams((init?.body as string | undefined) ?? '').get('token') ?? ''

  waiting += 1

  return (gate ?? Promise.resolve()).then(() => {
    const answer =
      failOnly && token !== failOnly ? new Response(null, { status: 200 }) : revokeAnswer()

    if (answer.ok) revoked.push(token)

    return answer
  })
}) as typeof fetch)

const googleError = (status: number, error: string) => Response.json({ error }, { status })

// The caller's team role is whatever the test names in x-test-role.
const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError((error, c) =>
  error instanceof AppError
    ? c.json({ code: error.code }, error.status as 400)
    : c.json({ code: 'internal' }, 500),
)
app.use('*', async (c, next) => {
  c.set('userId', 'admin-1')
  c.set('teamId', TEAM as VerifiedTeamId)
  c.set('teamRole', (c.req.header('x-test-role') ?? 'MEMBER') as never)
  await next()
})
app.route('/', googleOAuthClientRoutes)

const CLIENT = { clientId: 'team.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' }

function put(role: string, body: unknown) {
  return app.request('/', {
    method: 'PUT',
    headers: { 'x-test-role': role, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const remove = () =>
  app.request('/', { method: 'DELETE', headers: { 'x-test-role': 'ADMINISTRATOR' } })

function grant(
  userId: string,
  provider: string,
  teamId = TEAM,
  token = `${userId}-${provider}`,
  providerUserId = `${userId}-google`,
): Grant {
  return {
    _id: new ObjectId(),
    teamId,
    provider,
    userId,
    providerUserId,
    encryptedAccessToken: { sealed: token } as unknown as EncryptedSecret,
  }
}

// Holds every revoke until `count` requests are waiting at Google.
async function holdAtGoogle(count: number): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<undefined>()

  gate = promise
  while (!enough(count)) await Bun.sleep(1)

  return () => resolve(undefined)
}

const enough = (count: number) => waiting >= count

/** Runs two requests side by side, each past its read of the client before either writes. */
async function together(
  first: () => Response | Promise<Response>,
  second: () => Response | Promise<Response>,
): Promise<[Response, Response]> {
  const { promise, resolve } = Promise.withResolvers<undefined>()

  gate = promise
  const results = Promise.all([first(), second()])

  while (!enough(2)) await Bun.sleep(1)
  resolve(undefined)

  return results
}

const remaining = () => grants.map((g) => `${g.userId}:${g.provider}`)

beforeEach(() => {
  config.agent.publicBackendUrl = undefined
  config.agent.backendUrl = undefined
  doc = null
  failDelete = false
  failRevoke = false
  revokeAnswer = () => new Response(null, { status: 200 })
  failOnly = null
  gate = null
  waiting = 0
  revoked.length = 0
  composioDeleted.length = 0
  composioPaused.length = 0
  grants = [
    grant('alice', 'gmail'),
    grant('alice', 'google-drive'),
    grant('bob', 'gmail'),
    grant('alice', 'github'),
    grant('carol', 'gmail', 'other-team'),
  ]
})

describe('team Google OAuth client', () => {
  test('an admin saves it with the secret sealed, and no read returns the secret', async () => {
    const res = await put('ADMINISTRATOR', CLIENT)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ clientId: CLIENT.clientId })
    expect(doc?.googleOAuthClient).toMatchObject({
      clientId: CLIENT.clientId,
      encryptedClientSecret: { sealed: CLIENT.clientSecret },
      updatedBy: 'admin-1',
    })
    const read = await app.request('/', { headers: { 'x-test-role': 'MEMBER' } })
    const text = await read.text()

    expect(JSON.parse(text)).toEqual({
      clientId: CLIENT.clientId,
      composio: false,
      redirectUris: [],
    })
    expect(text).not.toContain(CLIENT.clientSecret)
  })

  test('members cannot change or remove it', async () => {
    expect((await put('MEMBER', CLIENT)).status).toBe(403)
    expect((await app.request('/', { method: 'DELETE' })).status).toBe(403)
    expect(doc).toBeNull()
  })

  test('rejects something that is not a Google client ID', async () => {
    expect((await put('ADMINISTRATOR', { ...CLIENT, clientId: 'not-a-client' })).status).toBe(400)
    expect(doc).toBeNull()
  })

  test('an admin removes it, and reads report none', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const res = await remove()

    expect(res.status).toBe(204)
    expect(await (await app.request('/')).json()).toEqual({
      clientId: null,
      composio: false,
      redirectUris: [],
    })
  })

  test('a different client revokes the team’s grants once per Google account, and drops them', async () => {
    await put('ADMINISTRATOR', CLIENT)
    // The first save had no client before it, so it ended nothing.
    expect(revoked).toEqual([])
    expect(grants).toHaveLength(5)

    await put('ADMINISTRATOR', { ...CLIENT, clientId: 'other.apps.googleusercontent.com' })

    // Alice's two grants share one authorization, so one revoke covers both.
    expect([...revoked].sort((a, b) => a.localeCompare(b))).toEqual(['alice-gmail', 'bob-gmail'])
    // Only this team's Google grants went: neither GitHub nor another team.
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
  })

  test('each of a member’s Composio connections is deleted, not just the first', async () => {
    grants = [
      {
        _id: new ObjectId(),
        teamId: TEAM,
        provider: 'gmail',
        userId: 'dana',
        composioAccountId: 'ca_gmail',
      },
      {
        _id: new ObjectId(),
        teamId: TEAM,
        provider: 'google-calendar',
        userId: 'dana',
        composioAccountId: 'ca_cal',
      },
      grant('dana', 'google-drive'),
    ]
    await put('ADMINISTRATOR', CLIENT)
    await put('ADMINISTRATOR', { ...CLIENT, clientId: 'other.apps.googleusercontent.com' })

    expect([...composioDeleted].sort((a, b) => a.localeCompare(b))).toEqual(['ca_cal', 'ca_gmail'])
    // Their Triggers are paused, saying why, before each connection goes.
    expect([...composioPaused].sort((a, b) => a.localeCompare(b))).toEqual(
      ['ca_cal', 'ca_gmail'].map(
        (id) => `${id}: The account this Trigger watched was disconnected. The Trigger was paused.`,
      ),
    )
    // The Google grant is still revoked once, though the Composio rows came first.
    expect(revoked).toEqual(['dana-google-drive'])
    expect(remaining()).toEqual([])
  })

  test('a new secret for the same client keeps the grants and their authorization', async () => {
    await put('ADMINISTRATOR', CLIENT)
    await put('ADMINISTRATOR', { ...CLIENT, clientSecret: 'rotated' })

    // The refresh tokens still work with the same client, so nothing ends.
    expect(revoked).toEqual([])
    expect(grants).toHaveLength(5)
  })

  test('each of a member’s Google accounts is revoked, not just the first', async () => {
    grants = [
      grant('alice', 'gmail', TEAM, 'alice-work-gmail', 'alice-work'),
      grant('alice', 'google-drive', TEAM, 'alice-work-drive', 'alice-work'),
      grant('alice', 'gmail', TEAM, 'alice-home-gmail', 'alice-home'),
    ]
    await put('ADMINISTRATOR', CLIENT)
    expect((await remove()).status).toBe(204)

    // Each Google account has its own grant; its two providers still share one revoke.
    expect([...revoked].sort((a, b) => a.localeCompare(b))).toEqual([
      'alice-home-gmail',
      'alice-work-gmail',
    ])
    expect(remaining()).toEqual([])
  })

  test('removing the client revokes its grants too', async () => {
    await put('ADMINISTRATOR', CLIENT)
    expect((await remove()).status).toBe(204)

    expect([...revoked].sort((a, b) => a.localeCompare(b))).toEqual(['alice-gmail', 'bob-gmail'])
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
    expect(doc?.googleOAuthClient).toBeUndefined()
  })

  test('a failed cleanup changes nothing, so the save can be retried', async () => {
    await put('ADMINISTRATOR', CLIENT)
    failDelete = true

    const failed = await put('ADMINISTRATOR', {
      ...CLIENT,
      clientId: 'other.apps.googleusercontent.com',
    })

    expect(failed.status).toBe(500)
    // The client was not replaced: its grants still belong to it.
    expect((doc?.googleOAuthClient as { clientId: string }).clientId).toBe(CLIENT.clientId)
    expect(grants).toHaveLength(5)

    failDelete = false

    expect(
      (
        await put('ADMINISTRATOR', {
          ...CLIENT,
          clientId: 'other.apps.googleusercontent.com',
        })
      ).status,
    ).toBe(200)
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
  })

  const OTHER = { ...CLIENT, clientId: 'other.apps.googleusercontent.com' }

  test('the stored refresh token is revoked, since the access token has usually expired', async () => {
    grants = [
      {
        ...grant('alice', 'gmail'),
        encryptedRefreshToken: { sealed: 'alice-refresh' } as unknown as EncryptedSecret,
      },
    ]
    await put('ADMINISTRATOR', CLIENT)
    expect((await remove()).status).toBe(204)

    expect(revoked).toEqual(['alice-refresh'])
    expect(remaining()).toEqual([])
  })

  test('an error from Google keeps the grants and the client, so saving again retries', async () => {
    await put('ADMINISTRATOR', CLIENT)
    revokeAnswer = () => new Response(null, { status: 503 })

    const failed = await put('ADMINISTRATOR', OTHER)

    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({ code: 'google_revoke_failed' })
    expect(clientId()).toBe(CLIENT.clientId)
    expect(grants).toHaveLength(5)

    revokeAnswer = () => new Response(null, { status: 200 })

    expect((await put('ADMINISTRATOR', OTHER)).status).toBe(200)
    expect([...revoked].sort((a, b) => a.localeCompare(b))).toEqual(['alice-gmail', 'bob-gmail'])
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
    expect(clientId()).toBe(OTHER.clientId)
  })

  test('an unreachable Google keeps the grants, and removing the client fails too', async () => {
    await put('ADMINISTRATOR', CLIENT)
    failRevoke = true

    expect((await put('ADMINISTRATOR', OTHER)).status).toBe(502)
    expect((await remove()).status).toBe(502)
    expect(clientId()).toBe(CLIENT.clientId)
    expect(grants).toHaveLength(5)
  })

  test('grants Google ended are dropped even when another account could not be', async () => {
    await put('ADMINISTRATOR', CLIENT)
    failOnly = 'bob-gmail'
    revokeAnswer = () => new Response(null, { status: 500 })

    expect((await remove()).status).toBe(502)
    expect(remaining()).toEqual(['bob:gmail', 'alice:github', 'carol:gmail'])
    expect(clientId()).toBe(CLIENT.clientId)
  })

  test('invalid_token means nothing is left at Google, so the grants go', async () => {
    await put('ADMINISTRATOR', CLIENT)
    revokeAnswer = () => googleError(400, 'invalid_token')

    expect((await remove()).status).toBe(204)
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
  })

  test('a refusal a retry cannot change is logged, and the grants go', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => null)

    try {
      await put('ADMINISTRATOR', CLIENT)
      revokeAnswer = () => googleError(400, 'unsupported_token_type')

      expect((await remove()).status).toBe(204)
      expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
      expect(logged.mock.calls.join('\n')).toContain('personal_credential.revoke_failed')
    } finally {
      logged.mockRestore()
    }
  })

  test('of two admins replacing the client at once, the second gets a conflict', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const results = await together(
      () => put('ADMINISTRATOR', { ...CLIENT, clientId: 'x.apps.googleusercontent.com' }),
      () => put('ADMINISTRATOR', { ...CLIENT, clientId: 'y.apps.googleusercontent.com' }),
    )

    expect(results.map((res) => res.status)).toEqual([200, 409])
    expect(await results[1].json()).toEqual({ code: 'google_oauth_client_conflict' })
    expect(clientId()).toBe('x.apps.googleusercontent.com')
  })

  test('a member who connects while Google answers is ended with the old client too', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const replacement = put('ADMINISTRATOR', OTHER)
    const release = await holdAtGoogle(1)

    // Dave's connection is stored after the cleanup listed the team's grants.
    grants.push(grant('dave', 'gmail'))
    release()

    expect((await replacement).ok).toBe(true)
    expect(revoked).toContain('dave-gmail')
    expect(remaining()).toEqual(['alice:github', 'carol:gmail'])
    expect(clientId()).toBe(OTHER.clientId)
  })

  test('a removal does not remove a client another admin saved meanwhile', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const removal = remove()
    const release = await holdAtGoogle(1)

    // Another admin's replacement lands while this removal waits at Google.
    doc = { ...doc, googleOAuthClient: { clientId: OTHER.clientId } }
    release()

    expect((await removal).status).toBe(409)
    expect(clientId()).toBe(OTHER.clientId)
  })

  test('a removal that lost to another admin stops before revoking the new client’s grants', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const removal = remove()
    const release = await holdAtGoogle(1)

    // Alice's revoke is already at Google when another admin saves a different client.
    doc = { ...doc, googleOAuthClient: { clientId: OTHER.clientId } }
    release()

    expect((await removal).status).toBe(409)
    // What Google ended is forgotten; Bob, who may have connected through the new client, is kept.
    expect(revoked).toEqual(['alice-gmail'])
    expect(remaining()).toEqual(['bob:gmail', 'alice:github', 'carol:gmail'])
    expect(clientId()).toBe(OTHER.clientId)
  })

  test('of a removal and a replacement at once, only one succeeds', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const [saved, removed] = await together(
      () => put('ADMINISTRATOR', OTHER),
      () => remove(),
    )

    // Whichever wrote first stands, and the other is told it lost.
    expect([saved.status, removed.status].sort((a, b) => a - b)).toEqual(
      saved.status === 200 ? [200, 409] : [204, 409],
    )
    expect(clientId()).toBe(saved.status === 200 ? OTHER.clientId : undefined)
  })

  test('two removals at once both succeed', async () => {
    await put('ADMINISTRATOR', CLIENT)
    const results = await together(remove, remove)

    expect(results.map((res) => res.status)).toEqual([204, 204])
    expect(clientId()).toBeUndefined()
  })

  test('a first save conflicts with a client another admin saved meanwhile', async () => {
    doc = {}
    const results = await Promise.all([put('ADMINISTRATOR', CLIENT), put('ADMINISTRATOR', OTHER)])

    expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([200, 409])
  })

  test('returns redirectUris for all Google providers when public backend URL is configured', async () => {
    config.agent.publicBackendUrl = 'https://api.example.com/'

    const res = await app.request('/', { headers: { 'x-test-role': 'ADMINISTRATOR' } })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      clientId: null,
      composio: false,
      redirectUris: GOOGLE_PROVIDERS.map(
        (provider) => `https://api.example.com/personal-credentials/${provider}/callback`,
      ),
    })
  })
})
