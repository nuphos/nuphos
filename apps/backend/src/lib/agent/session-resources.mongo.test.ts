// Linking resources against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations } from './db/shared'
import { bindSessionResource } from './session-resources'

import { invalidateInstallationToken } from '@/lib/byos/github'
import { closeDb, connectDb } from '@/lib/db'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useGithubAppAuth } from '@/lib/test/doubles/github-app-auth'
import { useGithubHttp } from '@/lib/test/doubles/github-http'
import { useIdentity } from '@/lib/test/doubles/identity'

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
useByosAccount({ findGithubInstallation: async () => ({ installationId: 12 }) })
// Every other kind of credential is offered as none.
const offered = new Proxy(
  { githubInstallations: [{ installationId: '12' }] } as Record<string, unknown>,
  {
    get: (target, key: string) => target[key] ?? [],
  },
)

useCredentialOptions({ getAgentCredentialOptions: async () => offered as never })
useGithubAppAuth({ generateAppJwt: () => 'test-jwt' })
useGithubHttp({
  githubFetch: async (url) => {
    if (url.includes('/access_tokens'))
      return Response.json({ token: 'test-token', expires_at: '2099-01-01T00:00:00Z' })
    if (url.includes('/check-runs')) return Response.json({ check_runs: [] })
    if (url.endsWith('/status')) return Response.json({ state: 'success', total_count: 0 })
    if (url.includes('/reviews')) return Response.json([])

    return Response.json({
      number: 56,
      title: 'PR',
      state: 'open',
      merged: false,
      draft: false,
      mergeable_state: 'clean',
      head: { sha: 'a'.repeat(40) },
      base: { repo: { id: 34, full_name: 'org/repo' } },
    })
  },
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('linked resources on a real database', () => {
  beforeAll(async () => {
    await connectDb()
    invalidateInstallationToken(12)
  })
  afterAll(async () => {
    await closeDb()
  })

  const arrange = async (finished: number) => {
    const teamId = new ObjectId().toHexString()
    const sessionId = randomUUID()

    await agentConversations().insertOne({
      sessionId,
      userId: 'owner',
      teamId,
      generalAccess: 'none',
      credentialAccess: { githubInstallationIds: ['12'] },
      linkedResources: Array.from({ length: finished }, (_, i) => ({
        id: `old-${i}`,
        key: `github/12/34/${1000 + i}`,
        provider: 'github',
        integrationId: '12',
        resourceId: `34/${1000 + i}`,
        title: 'Merged PR',
        state: 'merged',
        url: `https://github.com/org/repo/pull/${1000 + i}`,
        linkedAt: new Date().toISOString(),
      })),
    } as never)

    return { teamId, sessionId, userId: 'owner' }
  }
  const input = {
    provider: 'github' as const,
    installationId: 12,
    repository: 'org/repo',
    number: 56,
  }
  const linksOf = async (sessionId: string) =>
    (await agentConversations().findOne({ sessionId }))?.linkedResources ?? []

  test('a conversation with 50 finished links still links a 51st', async () => {
    const actor = await arrange(50)
    const linked = await bindSessionResource(actor, input)

    expect(linked.key).toBe('github/12/34/56')
    expect(await linksOf(actor.sessionId)).toHaveLength(51)
  })

  test('two concurrent binds of the same resource leave exactly one link', async () => {
    const actor = await arrange(0)
    const [first, second] = await Promise.all([
      bindSessionResource(actor, input),
      bindSessionResource(actor, input),
    ])

    expect(second.key).toBe(first.key)
    expect(await linksOf(actor.sessionId)).toHaveLength(1)
  })

  test('a Bot with an All selection stored before the installation was connected links its pull request', async () => {
    const actor = await arrange(0)

    await agentConversations().updateOne(
      { sessionId: actor.sessionId },
      {
        $set: {
          avatar: 'bot',
          credentialAccess: { allCredentials: true, githubInstallationIds: [] } as never,
        },
      },
    )
    const linked = await bindSessionResource(actor, input)

    expect(linked.key).toBe('github/12/34/56')
    expect(await linksOf(actor.sessionId)).toHaveLength(1)
  })
})
