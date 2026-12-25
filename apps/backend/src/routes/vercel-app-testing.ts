import { afterEach, beforeEach, expect } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import { vercelAppRoutes } from './vercel-app'
import { vercelIntegrationsRoutes } from './vercel-integrations'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { VercelIntegrationBinding } from '@/models'

// Shared harness for the Vercel route tests: in-memory models and a fake
// Vercel API. Each test file calls installVercelHarness() to register them.

export const TEAM = new ObjectId()
export const MEMBER = new ObjectId().toHexString()

type Pending = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  expiresAt: Date
}
type Staged = Record<string, unknown> & { _id: string; provider: string }

export const s = {
  pending: [] as Pending[],
  staged: [] as Staged[],
  stored: [] as VercelIntegrationBinding[],
  writes: 0,
  calls: [] as string[],
  profileFails: false,
  codeRejected: false,
  role: 'ADMINISTRATOR' as 'ADMINISTRATOR' | 'VIEWER',
  // An owner changed who may use the binding after its disconnect was allowed.
  accessChanged: false,
}

/** Installs the doubles and hooks; call once at the top of each test file. */
export function installVercelHarness() {
  // A new binding's default share reads the team; these tests run without one.
  useIdentity({ getTeamMembership: async () => null })

  const realFetch = globalThis.fetch
  const saved = {
    ...config.byos.vercel,
    publicBackendUrl: config.agent.publicBackendUrl,
    backendUrl: config.agent.backendUrl,
    deferred: config.byos.connectorOAuthDeferredBind,
  }

  useModels({
    vercelPendingOAuth: () => ({
      insertOne: async (doc: Pending) => {
        s.pending.push(doc)

        return { acknowledged: true }
      },
      findOneAndDelete: async (filter: { _id: string }) => {
        const index = s.pending.findIndex((p) => p._id === filter._id)

        return index < 0 ? null : s.pending.splice(index, 1)[0]
      },
      deleteOne: async (filter: { _id: string }) => {
        s.pending = s.pending.filter((p) => p._id !== filter._id)

        return { acknowledged: true }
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
      deleteOne: async (filter: { _id: string; provider: string }) => {
        s.staged = s.staged.filter((r) => r._id !== filter._id || r.provider !== filter.provider)

        return { acknowledged: true }
      },
    }),
    teamByosBindings: () => ({
      findOne: async () => ({ vercelIntegrations: s.stored }),
      updateOne: async (
        _filter: unknown,
        update: {
          $push?: { vercelIntegrations: VercelIntegrationBinding }
          $pull?: { vercelIntegrations: { id: ObjectId } }
          $set?: Record<string, unknown>
        },
      ) => {
        if (update.$pull) {
          if (s.accessChanged) return { matchedCount: 0 }
          const { id } = update.$pull.vercelIntegrations

          s.stored = s.stored.filter((b) => !b.id.equals(id))

          return { matchedCount: 1 }
        }
        if (update.$push) s.stored.push(update.$push.vercelIntegrations)
        if (update.$set?.['vercelIntegrations.$'])
          s.stored = [update.$set['vercelIntegrations.$'] as VercelIntegrationBinding]
        s.writes += 1

        return { matchedCount: 1 }
      },
      countDocuments: async () => s.stored.length,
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
      codeRejected: false,
      role: 'ADMINISTRATOR',
      accessChanged: false,
    })
    Object.assign(config.byos.vercel, {
      clientId: 'client-fixture',
      clientSecret: 'secret-fixture',
      integrationSlug: 'nuphos-fixture',
      apiBaseUrl: 'https://vercel.example',
    })
    config.agent.publicBackendUrl = 'https://app.example'
    config.agent.backendUrl = undefined
    config.byos.connectorOAuthDeferredBind = false
    globalThis.fetch = (async (url: string | URL | Request) => {
      const path = new URL(url instanceof Request ? url.url : url.toString()).pathname

      s.calls.push(path)
      if (path === '/v2/oauth/access_token')
        return s.codeRejected
          ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
          : new Response(
              JSON.stringify({
                access_token: 'token-fixture',
                token_type: 'Bearer',
                installation_id: 'icfg_fixture',
                user_id: 'vercel-user',
                team_id: null,
              }),
            )

      return s.profileFails
        ? new Response('{}', { status: 500 })
        : new Response(
            JSON.stringify({ user: { id: 'vercel-user', username: 'Fixture', email: null } }),
          )
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    const { publicBackendUrl, backendUrl, deferred, ...vercel } = saved

    Object.assign(config.byos.vercel, vercel)
    config.agent.publicBackendUrl = publicBackendUrl
    config.agent.backendUrl = backendUrl
    config.byos.connectorOAuthDeferredBind = deferred
  })
}

export function app() {
  const outer = new Hono<{ Variables: TeamAuthVariables }>()

  outer.onError(errorHandler)
  outer.use('/vercel-integrations/*', async (c, next) => {
    c.set('teamId', TEAM.toHexString() as VerifiedTeamId)
    c.set('userId', MEMBER)
    c.set('teamRole', s.role)
    await next()
  })
  outer.route('/vercel-integrations', vercelIntegrationsRoutes)
  outer.route('/vercel-app', vercelAppRoutes)

  return outer
}

export async function start(body?: object) {
  const response = await app().request('/vercel-integrations/start-oauth', {
    method: 'POST',
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

  expect(response.status).toBe(200)

  return (await response.json()) as { state: string }
}
