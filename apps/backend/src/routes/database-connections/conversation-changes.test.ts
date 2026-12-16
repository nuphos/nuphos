import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import type { ConversationTeamAuthVariables } from '@/routes/teams/conversation-auth'
import type { DatabaseAgentPolicy, DatabaseChangeRequest, DatabaseConnection } from '@/models'
import type { TeamAuthVariables } from '@/middleware/auth'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useAgentPlans } from '@/lib/test/doubles/agent-plans'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

const teamId = new ObjectId()
const connectionId = new ObjectId()
const editorId = new ObjectId().toHexString()
const viewerId = new ObjectId().toHexString()
const excludedId = new ObjectId().toHexString()

let currentRole: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER' = 'EDITOR'
let currentUserId = editorId
let currentAgent:
  { sessionId: string; ownerId: string; credentialLimit?: { kind: string; id: string } } | undefined
let currentPolicy: DatabaseAgentPolicy = 'read-only'
let currentAllowList: string[] = ['*']
let currentEngine: DatabaseConnection['engine'] = 'mongodb'
let storedChanges: DatabaseChangeRequest[] = []
let savedEncryptionKey: string | undefined

function makeConnection(): DatabaseConnection {
  const now = new Date('2026-12-16T00:00:00.000Z')

  return {
    _id: connectionId,
    teamId,
    name: 'staging-orders',
    engine: currentEngine,
    environment: 'staging',
    tags: ['orders'],
    endpoint: 'mongodb://db.example.invalid:27017/app',
    databaseName: 'app',
    tls: { enabled: true, mode: 'enabled' },
    networkMode: 'public',
    access: {
      memberAllowList: currentAllowList,
      agentPolicy: currentPolicy,
      updatedAt: now,
      updatedBy: editorId,
    },
    relations: [],
    health: {
      status: 'healthy',
      checkedAt: now,
      latencyMs: 12,
      message: null,
      errorCategory: null,
      databaseName: 'app',
      serverVersion: '8.0.0',
      readOnly: 'writable',
    },
    createdBy: editorId,
    updatedBy: editorId,
    createdAt: now,
    updatedAt: now,
  }
}

useModels({
  databaseConnections: () => ({
    findOne: async (query: { _id?: ObjectId; teamId?: ObjectId }) => {
      if (query._id?.equals(connectionId) && query.teamId?.equals(teamId)) {
        return makeConnection()
      }

      return null
    },
  }),
  databaseChangeRequests: () => ({
    insertOne: async (doc: DatabaseChangeRequest) => {
      storedChanges.push(doc)

      return { insertedId: doc._id }
    },
    updateMany: async () => ({ modifiedCount: 0 }),
    findOne: async (query: { _id?: ObjectId; teamId?: ObjectId; connectionId?: ObjectId }) =>
      storedChanges.find(
        (row) =>
          (!query._id || row._id.equals(query._id)) &&
          (!query.teamId || row.teamId.equals(query.teamId)) &&
          (!query.connectionId || row.connectionId.equals(query.connectionId)),
      ) ?? null,
    find: (query: { status?: string }) => {
      const matched = storedChanges.filter((row) => !query.status || row.status === query.status)

      return {
        sort: () => ({
          limit: () => ({
            toArray: async () => [...matched],
          }),
        }),
      }
    },
  }),
})

useAgentPlans({
  listMongoDatabasePlanDocuments: async () => [],
})

useIdentity({
  getTeamMembers: async () => [
    { id: editorId, role: 'EDITOR', email: 'editor@example.test', name: 'Editor' },
    { id: viewerId, role: 'VIEWER', email: 'viewer@example.test', name: 'Viewer' },
    { id: excludedId, role: 'EDITOR', email: 'excluded@example.test', name: 'Excluded' },
  ],
})

const { dispatchConversationTeamApi } = await import('@/routes/teams/conversation-auth')
const { databaseConnectionsRoutes } = await import('@/routes/database-connections')

const app = new Hono<{ Variables: TeamAuthVariables & ConversationTeamAuthVariables }>()

app.onError(errorHandler)
app.use('/teams/:teamId/*', async (c, next) => {
  c.set('teamId', c.req.param('teamId'))
  c.set('userId', currentUserId)
  c.set('teamRole', currentRole)
  if (currentAgent) c.set('conversationAgent', currentAgent as never)
  await next()
})
app.use('/teams/:teamId/*', dispatchConversationTeamApi)
app.route('/teams/:teamId/database-connections', databaseConnectionsRoutes)

const validDraftPayload = {
  title: 'Backfill archived flag on stale sample orders',
  description: 'Mark synthetic staging orders older than 30 days as archived.',
  risk: 'Updates matching rows in staging.orders only.',
  rollbackPlan: 'Unset archived on matched order IDs.',
  statement: {
    operation: 'updateOne',
    database: 'app',
    collection: 'orders',
    filter: { orderCode: 'ORD-1001' },
    update: { $set: { archived: true } },
  },
}

function basePath(): string {
  return `/teams/${teamId.toHexString()}/database-connections/${connectionId.toHexString()}`
}

beforeEach(() => {
  savedEncryptionKey = config.byos.database.encryptionKey
  config.byos.database.encryptionKey = 'a'.repeat(64)
  currentRole = 'EDITOR'
  currentUserId = editorId
  currentAgent = { sessionId: 'conv-session-1', ownerId: editorId }
  currentPolicy = 'read-only'
  currentAllowList = ['*']
  currentEngine = 'mongodb'
  storedChanges = []
})

afterEach(() => {
  config.byos.database.encryptionKey = savedEncryptionKey
})

describe('conversation database change draft boundary', () => {
  test('allows an Editor conversation on a read-only MongoDB connection to create and inspect a draft only', async () => {
    const createRes = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as {
      id: string
      status: string
      requesterUserId: string
      executionId: string | null
      approvals: unknown[]
    }

    expect(created.status).toBe('draft')
    expect(created.requesterUserId).toBe(editorId)
    expect(created.executionId).toBeNull()
    expect(created.approvals).toEqual([])
    expect(storedChanges).toHaveLength(1)
    expect(storedChanges[0]?.status).toBe('draft')

    const listRes = await app.request(`${basePath()}/changes`)

    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as { changes: { id: string; status: string }[] }

    expect(listed.changes).toHaveLength(1)
    expect(listed.changes[0]?.id).toBe(created.id)
    expect(listed.changes[0]?.status).toBe('draft')

    const detailRes = await app.request(`${basePath()}/changes/${created.id}`)

    expect(detailRes.status).toBe(200)
    expect(((await detailRes.json()) as { id: string }).id).toBe(created.id)
  })

  test('blocks submit, approve, reject, cancel, execute, and edit routes from conversations', async () => {
    const createRes = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })
    const { id } = (await createRes.json()) as { id: string }

    for (const [method, suffix] of [
      ['PATCH', `/changes/${id}`],
      ['DELETE', `/changes/${id}`],
      ['POST', `/changes/${id}/submit`],
      ['POST', `/changes/${id}/approve`],
      ['POST', `/changes/${id}/reject`],
      ['POST', `/changes/${id}/cancel`],
      ['POST', `/changes/${id}/execute`],
    ] as const) {
      const res = await app.request(`${basePath()}${suffix}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })

      expect(res.status, `${method} ${suffix}`).toBe(403)
      expect(await res.text()).toContain('conversation_api_forbidden')
    }

    expect(storedChanges[0]?.status).toBe('draft')
    expect(storedChanges[0]?.executionId).toBeNull()
  })

  test('denies VIEWER role and excluded members from drafting changes', async () => {
    currentRole = 'VIEWER'
    currentUserId = viewerId
    const viewerRes = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(viewerRes.status).toBe(403)
    expect(storedChanges).toHaveLength(0)

    currentRole = 'EDITOR'
    currentUserId = excludedId
    currentAllowList = [editorId]
    const excludedRes = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(excludedRes.status).toBe(403)
    expect(await excludedRes.text()).toContain('database_connection_access_denied')
    expect(storedChanges).toHaveLength(0)
  })

  test('enforces connection agentPolicy for conversation callers without blocking humans', async () => {
    for (const policy of ['disabled', 'metadata-only'] as const) {
      currentPolicy = policy
      const postRes = await app.request(`${basePath()}/changes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validDraftPayload),
      })

      expect(postRes.status, `POST under ${policy}`).toBe(403)
      expect(await postRes.text()).toContain('database_agent_policy_denied')

      const getRes = await app.request(`${basePath()}/changes`)

      expect(getRes.status, `GET under ${policy}`).toBe(403)
      expect(await getRes.text()).toContain('database_agent_policy_denied')
    }

    // Human callers (no conversationAgent) can still draft changes even when agentPolicy is disabled.
    currentPolicy = 'disabled'
    currentAgent = undefined
    const humanRes = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(humanRes.status).toBe(201)
    expect(storedChanges).toHaveLength(1)
  })

  test('denies dashboard panel tokens and credential-limited tokens on database change routes', async () => {
    currentAgent = {
      sessionId: `dashboard-panel-${new ObjectId().toHexString()}`,
      ownerId: editorId,
    }
    const panelPost = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(panelPost.status).toBe(403)
    const panelGet = await app.request(`${basePath()}/changes`)

    expect(panelGet.status).toBe(403)

    currentAgent = {
      sessionId: 'conv-session-1',
      ownerId: editorId,
      credentialLimit: { kind: 'aws', id: '123456789012' },
    }
    const limitedPost = await app.request(`${basePath()}/changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDraftPayload),
    })

    expect(limitedPost.status).toBe(403)
    expect(storedChanges).toHaveLength(0)
  })
})
