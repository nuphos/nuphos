import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioClient from '@/lib/composio'
import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import { supabaseAppRoutes } from './supabase-app'
import { supabaseIntegrationsRoutes } from './supabase-integrations'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { SupabaseIntegrationBinding } from '@/models'

// Shared harness for the Supabase route tests: in-memory models and a fake
// Composio API. Each test file calls installSupabaseHarness() to register them.

export const TEAM = new ObjectId()
export const MEMBER = new ObjectId().toHexString()

type Pending = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  composioAccountId: string
  expiresAt: Date
}
type Staged = Record<string, unknown> & { _id: string; provider: string }

export const s = {
  pending: [] as Pending[],
  staged: [] as Staged[],
  stored: [] as SupabaseIntegrationBinding[],
  writes: 0,
  calls: [] as string[],
  callbackUrls: [] as string[],
  deleted: [] as string[],
  profileFails: false,
  cleanupFails: false,
  role: 'ADMINISTRATOR' as 'ADMINISTRATOR' | 'VIEWER',
  // An owner changed who may use the binding after its disconnect was allowed.
  accessChanged: false,
  // Runs between a disconnect reading the binding and pulling it, e.g. a reconnect.
  beforePull: undefined as undefined | (() => Promise<void>),
}

/** Installs the doubles and hooks; call once at the top of each test file. */
export function installSupabaseHarness() {
  // A new binding's default share reads the team; these tests run without one.
  useIdentity({ getTeamMembership: async () => null })

  const realFetch = globalThis.fetch
  let authConfigSpy: { mockRestore: () => void } | undefined

  beforeAll(() => {
    authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_fixture')
  })
  afterAll(() => authConfigSpy?.mockRestore())
  const saved = {
    ...config.byos.composio,
    publicBackendUrl: config.agent.publicBackendUrl,
    backendUrl: config.agent.backendUrl,
    deferred: config.byos.connectorOAuthDeferredBind,
  }

  useModels({
    supabasePendingOAuth: () => ({
      insertOne: async (doc: Pending) => {
        s.pending.push(doc)

        return { acknowledged: true }
      },
      findOneAndDelete: async (filter: { _id: string }) => {
        const index = s.pending.findIndex((p) => p._id === filter._id)

        return index < 0 ? null : s.pending.splice(index, 1)[0]
      },
    }),
    connectorOAuthReady: () => ({
      insertOne: async (doc: Staged) => {
        s.staged.push(doc)

        return { acknowledged: true }
      },
      findOneAndDelete: async (filter: { _id: string; provider: string }) => {
        const index = s.staged.findIndex(
          (r) => r._id === filter._id && r.provider === filter.provider,
        )

        return index < 0 ? null : s.staged.splice(index, 1)[0]
      },
    }),
    teamByosBindings: () => ({
      findOne: async () => ({ supabaseIntegrations: s.stored }),
      updateOne: async (
        _filter: unknown,
        update: {
          $push?: { supabaseIntegrations: SupabaseIntegrationBinding }
          $pull?: { supabaseIntegrations: { id: ObjectId; composioAccountId?: string } }
          $set?: Record<string, unknown>
        },
      ) => {
        if (update.$pull) {
          await s.beforePull?.()
          if (s.accessChanged) return { matchedCount: 0 }
          const { id, composioAccountId } = update.$pull.supabaseIntegrations
          const hit = (b: SupabaseIntegrationBinding) =>
            b.id.equals(id) &&
            (composioAccountId === undefined || b.composioAccountId === composioAccountId)

          if (!s.stored.some(hit)) return { matchedCount: 0 }
          s.stored = s.stored.filter((b) => !hit(b))

          return { matchedCount: 1 }
        }
        if (update.$push) s.stored.push(update.$push.supabaseIntegrations)
        if (update.$set?.['supabaseIntegrations.$'])
          s.stored = [update.$set['supabaseIntegrations.$'] as SupabaseIntegrationBinding]
        s.writes += 1

        return { matchedCount: 1 }
      },
      countDocuments: async (filter?: {
        supabaseIntegrations?: { $elemMatch?: { composioAccountId?: string } }
      }) => {
        const account = filter?.supabaseIntegrations?.$elemMatch?.composioAccountId

        return s.stored.filter((b) => account === undefined || b.composioAccountId === account)
          .length
      },
    }),
  })

  beforeEach(() => {
    Object.assign(s, {
      pending: [],
      staged: [],
      writes: 0,
      stored: [],
      calls: [],
      deleted: [],
      callbackUrls: [],
      profileFails: false,
      cleanupFails: false,
      role: 'ADMINISTRATOR',
      accessChanged: false,
      beforePull: undefined,
    })
    Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
    config.agent.publicBackendUrl = 'https://app.example'
    config.agent.backendUrl = undefined
    config.byos.connectorOAuthDeferredBind = false
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(url instanceof Request ? url.url : url.toString()).pathname

      s.calls.push(path)
      if (path.endsWith('/link'))
        s.callbackUrls.push(
          (JSON.parse(init?.body as string) as { callback_url: string }).callback_url,
        )
      if (init?.method === 'DELETE') {
        s.deleted.push(path)
        if (s.cleanupFails)
          return new Response(JSON.stringify({ error: { message: 'fixture-secret-marker' } }), {
            status: 503,
          })
      }
      const body = path.endsWith('/link')
        ? {
            redirect_url: 'https://connect.composio.dev/link/fixture',
            connected_account_id: 'ca_fixture',
          }
        : path.includes('/tools/execute/')
          ? {
              successful: !s.profileFails,
              data: { details: [{ id: 'supabase-org', name: 'Fixture', slug: 'fixture' }] },
            }
          : {
              status: 'ACTIVE',
              user_id: `${TEAM.toHexString()}:${MEMBER}`,
              toolkit: { slug: 'supabase' },
              auth_config: { id: 'ac_fixture' },
            }

      return new Response(JSON.stringify(body))
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    const { publicBackendUrl, backendUrl, deferred, ...composio } = saved

    Object.assign(config.byos.composio, composio)
    config.agent.publicBackendUrl = publicBackendUrl
    config.agent.backendUrl = backendUrl
    config.byos.connectorOAuthDeferredBind = deferred
  })
}

export function app() {
  const outer = new Hono<{ Variables: TeamAuthVariables }>()

  outer.onError(errorHandler)
  outer.use('/supabase-integrations/*', async (c, next) => {
    c.set('teamId', TEAM.toHexString() as VerifiedTeamId)
    c.set('userId', MEMBER)
    c.set('teamRole', s.role)
    await next()
  })
  outer.route('/supabase-integrations', supabaseIntegrationsRoutes)
  outer.route('/supabase-app', supabaseAppRoutes)

  return outer
}

export async function start(body?: object) {
  const response = await app().request('/supabase-integrations/start-oauth', {
    method: 'POST',
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

  expect(response.status).toBe(200)

  return (await response.json()) as { state: string }
}
