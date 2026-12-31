// Disconnecting an Asana or Plaud binding against a real MongoDB, through the real routes.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { Collection, ObjectId } from 'mongodb'

import { config } from '@/config'
import { createBinderOnlyAccess } from '@/lib/byos/access'
import { getAccessToken } from '@/lib/byos/asana'
import { encryptAsanaSecret, encryptPlaudSecret } from '@/lib/byos/secrets'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { teamByosBindings } from '@/models'

import { asanaAccountsRoutes } from './asana-accounts'
import { persistAsanaBinding } from './asana-app'
import { plaudAccountsRoutes } from './plaud-accounts'
import { persistPlaudBinding } from './plaud-app'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { BindingAccess } from '@/models'

useIdentity({ getTeamMembership: () => Promise.resolve(null) })

const MEMBER = new ObjectId().toHexString()
const KEY_ENVS = ['ASANA_TOKEN_ENCRYPTION_KEY', 'PLAUD_BYOK_ENCRYPTION_KEY'] as const

/** Stores a binding for the same account holding `token`, as a first connect or a reconnect. */
type Persist = (team: ObjectId, token: string, access: BindingAccess) => Promise<unknown>
const providers: {
  key: string
  path: string
  collection: 'asanaAccounts' | 'plaudAccounts'
  routes: Hono<{ Variables: TeamAuthVariables }>
  persist: Persist
  /** The token a revoke request sent to the provider, or null for any other request. */
  revoked: (url: string, init: RequestInit | undefined) => string | null
}[] = [
  {
    key: 'asana',
    path: '/asana-accounts',
    collection: 'asanaAccounts',
    routes: asanaAccountsRoutes,
    persist: (team, token, access) =>
      persistAsanaBinding(
        team,
        {
          accountGid: 'asana-user',
          accountName: 'Fixture',
          accountEmail: null,
          scope: 'default',
          encryptedAccessToken: encryptAsanaSecret(`access-${token}`),
          encryptedRefreshToken: encryptAsanaSecret(token),
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
        },
        access,
      ),
    revoked: (url, init) =>
      url.endsWith('/oauth_revoke')
        ? new URLSearchParams(init?.body as string | undefined).get('token')
        : null,
  },
  {
    key: 'plaud',
    path: '/plaud-accounts',
    collection: 'plaudAccounts',
    routes: plaudAccountsRoutes,
    persist: (team, token, access) =>
      persistPlaudBinding(
        team,
        {
          requesterUserId: MEMBER,
          plaudUserId: 'plaud-user',
          userName: 'Fixture',
          userEmail: null,
          // Each connect registers its own client.
          clientId: `client-${token}`,
          encryptedAccessToken: encryptPlaudSecret(token),
          encryptedRefreshToken: encryptPlaudSecret(`refresh-${token}`),
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
        },
        access,
      ),
    revoked: (url, init) =>
      url.endsWith('/revoke')
        ? (new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /, '') ?? null)
        : null,
  },
]

const savedAsana = { ...config.byos.asana }
const savedKeys = KEY_ENVS.map((env) => process.env[env])
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined
let pullSpy: { mockRestore: () => void } | undefined

/** Runs `between` once, after the route read the binding and right before its pull. */
function beforeThePull(between: () => Promise<unknown>) {
  const original = Reflect.get(Collection.prototype, 'updateOne') as (
    ...args: unknown[]
  ) => Promise<unknown>
  let pending = true

  pullSpy = spyOn(Collection.prototype, 'updateOne').mockImplementation(async function (
    this: Collection,
    ...args: unknown[]
  ) {
    if (pending && typeof args[1] === 'object' && args[1] !== null && '$pull' in args[1]) {
      pending = false
      await between()
    }

    return original.apply(this, args)
  } as never)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)(
  'Asana and Plaud binding disconnect on a real database',
  () => {
    beforeAll(async () => {
      await connectDb()
      for (const env of KEY_ENVS) process.env[env] = '00'.repeat(32)
      Object.assign(config.byos.asana, { clientId: 'fixture-client', clientSecret: 'fixture' })
    })
    beforeEach(() => {
      // Asana answers a refresh with a new access token and no refresh token.
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : input.toString()

        return Promise.resolve(
          Response.json(
            url.endsWith('/oauth_token')
              ? { access_token: 'refreshed', token_type: 'bearer', expires_in: 3600 }
              : {},
          ),
        )
      }) as typeof fetch)
    })
    afterEach(() => {
      pullSpy?.mockRestore()
      pullSpy = undefined
      fetchSpy?.mockRestore()
    })
    afterAll(async () => {
      Object.assign(config.byos.asana, savedAsana)
      KEY_ENVS.forEach((env, i) => {
        if (savedKeys[i] === undefined) Reflect.deleteProperty(process.env, env)
        else process.env[env] = savedKeys[i]
      })
      await closeDb()
    })

    for (const provider of providers) {
      /** The tokens the route asked the provider to revoke, in order. */
      const revoked = () =>
        (fetchSpy?.mock.calls ?? [])
          .map(([url, init]) =>
            provider.revoked(url instanceof Request ? url.url : url.toString(), init),
          )
          .filter((token) => token !== null)

      const arrange = async () => {
        const team = new ObjectId()
        const app = new Hono<{ Variables: TeamAuthVariables }>()

        app.use('*', async (c, next) => {
          c.set('teamId', team.toHexString() as VerifiedTeamId)
          c.set('userId', MEMBER)
          c.set('teamRole', 'ADMINISTRATOR')
          await next()
        })
        app.route(provider.path, provider.routes)
        app.onError(errorHandler)
        const access = createBinderOnlyAccess(MEMBER)

        await provider.persist(team, 'bound', access)
        const [binding] =
          (await teamByosBindings().findOne({ _id: team }))?.[provider.collection] ?? []
        const bindingId = binding?.id.toHexString() ?? ''
        const disconnect = () => app.request(`${provider.path}/${bindingId}`, { method: 'DELETE' })
        const bindings = async () =>
          ((await teamByosBindings().findOne({ _id: team }))?.[provider.collection] ?? []).map(
            (b) => b.id.toHexString(),
          )

        return { team, access, disconnect, bindings, bindingId }
      }

      test(`${provider.key}: disconnect removes the binding and revokes only supported grants`, async () => {
        const { disconnect, bindings } = await arrange()

        expect((await disconnect()).status).toBe(204)
        expect(await bindings()).toEqual([])
        expect(revoked()).toEqual(provider.key === 'asana' ? ['bound'] : [])
      })

      test(`${provider.key}: a reconnect before the pull keeps the new binding and its grant`, async () => {
        const { team, access, disconnect, bindings, bindingId } = await arrange()

        beforeThePull(() => provider.persist(team, 'reconnected', access))
        const response = await disconnect()

        expect(response.status).toBe(409)
        expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
          `${provider.key}_reconnect_conflict`,
        )
        // The reconnect keeps the binding id and swaps its tokens.
        expect(await bindings()).toEqual([bindingId])
        expect(revoked()).toEqual([])
      })

      if (provider.key === 'asana') {
        test('asana: a token refresh before the pull still removes the binding and revokes it', async () => {
          const { team, disconnect, bindings } = await arrange()
          const stored = async () =>
            ((await teamByosBindings().findOne({ _id: team }))?.asanaAccounts ?? [])[0]
          let refreshedUntil: Date | null | undefined

          beforeThePull(async () => {
            // Expire the access token so the handout refreshes it.
            await teamByosBindings().updateOne(
              { _id: team },
              { $set: { 'asanaAccounts.0.accessTokenExpiresAt': new Date(Date.now() - 60_000) } },
            )
            const binding = await stored()

            if (binding) await getAccessToken(team, binding)
            refreshedUntil = (await stored())?.accessTokenExpiresAt
          })
          const response = await disconnect()

          // The refresh landed before the pull.
          expect(refreshedUntil?.getTime()).toBeGreaterThan(Date.now())
          expect(response.status).toBe(204)
          expect(await bindings()).toEqual([])
          expect(revoked()).toEqual(['bound'])
        })
      }
    }
  },
)
