// Disconnecting a Composio-backed binding against a real MongoDB, through the real routes.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { Collection, ObjectId } from 'mongodb'

import { config } from '@/config'
import { createBinderOnlyAccess } from '@/lib/byos/access'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { teamByosBindings } from '@/models'

import { figmaIntegrationsRoutes, persistFigmaBinding } from './figma-integrations'
import { persistSupabaseBinding, supabaseIntegrationsRoutes } from './supabase-integrations'
import { persistTrelloBinding, trelloIntegrationsRoutes } from './trello-integrations'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { BindingAccess } from '@/models'

useIdentity({ getTeamMembership: () => Promise.resolve(null) })

const MEMBER = new ObjectId().toHexString()

type Persist = (
  team: ObjectId,
  account: string,
  access: BindingAccess,
) => Promise<Record<string, string>>
const providers: {
  key: string
  path: string
  collection: 'figmaIntegrations' | 'trelloIntegrations' | 'supabaseIntegrations'
  routes: Hono<{ Variables: TeamAuthVariables }>
  persist: Persist
}[] = [
  {
    key: 'figma',
    path: '/figma-integrations',
    collection: 'figmaIntegrations',
    routes: figmaIntegrationsRoutes,
    persist: (team, account, access) =>
      persistFigmaBinding(
        team,
        {
          figmaUserId: 'figma-user',
          handle: 'Fixture',
          email: null,
          authorizedBy: MEMBER,
          composioAccountId: account,
          composioUserId: `${team.toHexString()}:${MEMBER}`,
        },
        access,
      ),
  },
  {
    key: 'trello',
    path: '/trello-integrations',
    collection: 'trelloIntegrations',
    routes: trelloIntegrationsRoutes,
    persist: (team, account, access) =>
      persistTrelloBinding(
        team,
        {
          memberId: 'member-fixture',
          username: 'Fixture',
          authorizedBy: MEMBER,
          composioAccountId: account,
          composioUserId: `${team.toHexString()}:${MEMBER}`,
        },
        access,
      ),
  },
  {
    key: 'supabase',
    path: '/supabase-integrations',
    collection: 'supabaseIntegrations',
    routes: supabaseIntegrationsRoutes,
    persist: (team, account, access) =>
      persistSupabaseBinding(
        team,
        {
          supabaseOrgId: 'supabase-org',
          handle: 'Fixture',
          email: null,
          authorizedBy: MEMBER,
          composioAccountId: account,
          composioUserId: `${team.toHexString()}:${MEMBER}`,
        },
        access,
      ),
  },
]

const savedKey = config.byos.composio.apiKey
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined
let pullSpy: { mockRestore: () => void } | undefined

/** The Composio accounts the routes asked Composio to delete, in order. */
const deleted = () =>
  (fetchSpy?.mock.calls ?? [])
    .filter(([, init]) => init?.method === 'DELETE')
    .map(([url]) => (url instanceof Request ? url.url : url.toString()))
    .map((url) => decodeURIComponent(url.split('/').pop() ?? ''))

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
  'Composio binding disconnect on a real database',
  () => {
    beforeAll(async () => {
      await connectDb()
      Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
    })
    beforeEach(() => {
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(((_input: string | URL | Request) =>
        Promise.resolve(Response.json({}))) as typeof fetch)
    })
    afterEach(() => {
      pullSpy?.mockRestore()
      pullSpy = undefined
      fetchSpy?.mockRestore()
    })
    afterAll(async () => {
      Object.assign(config.byos.composio, { apiKey: savedKey })
      await closeDb()
    })

    for (const provider of providers) {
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
        const { binding_id: bindingId = '' } = await provider.persist(team, 'ca_bound', access)
        const disconnect = () => app.request(`${provider.path}/${bindingId}`, { method: 'DELETE' })
        const accounts = async () =>
          ((await teamByosBindings().findOne({ _id: team }))?.[provider.collection] ?? []).map(
            (b) => b.composioAccountId,
          )

        return { team, access, disconnect, accounts }
      }

      test(`${provider.key}: a disconnect removes the binding and then its account`, async () => {
        const { disconnect, accounts } = await arrange()

        expect((await disconnect()).status).toBe(204)
        expect(await accounts()).toEqual([])
        expect(deleted()).toEqual(['ca_bound'])
      })

      test(`${provider.key}: a reconnect before the pull keeps the new binding and its account`, async () => {
        const { team, access, disconnect, accounts } = await arrange()

        beforeThePull(() => provider.persist(team, 'ca_reconnected', access))
        const response = await disconnect()

        expect(response.status).toBe(409)
        expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
          `${provider.key}_reconnect_conflict`,
        )
        expect(await accounts()).toEqual(['ca_reconnected'])
        // The reconnect itself deletes the account it replaced; the disconnect deletes nothing.
        expect(deleted()).toEqual(['ca_bound'])
      })
    }
  },
)
