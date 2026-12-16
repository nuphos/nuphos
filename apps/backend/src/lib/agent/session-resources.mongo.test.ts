// Linking resources against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { invalidateInstallationToken } from '@/lib/byos/github'
import { closeDb, connectDb } from '@/lib/db'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useGithubAppAuth } from '@/lib/test/doubles/github-app-auth'
import { useGithubHttp } from '@/lib/test/doubles/github-http'
import { useIdentity } from '@/lib/test/doubles/identity'

import {
  backfillResourceLinks,
  storeResource,
  setupLinkIndexes,
  resourceLinks,
  withLinks,
} from './db/resource-links'
import { agentConversations } from './db/shared'
import { getConversations } from './db/conversations-list'
import { updateLinkedPull } from './resource-updates'
import { linkedConversations } from './session-resource-lookup'
import { bindSessionResource, unlinkSessionResource } from './session-resources'

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
useByosAccount({ findGithubInstallation: async () => ({ installationId: 12 }) })
// Every other kind of credential is offered as none.
const offered = new Proxy(
  { githubInstallations: [{ installationId: '12' }] } as Record<string, unknown>,
  {
    get: (target, key: string) => target[key] ?? [],
  },
)

useCredentialOptions({ getAgentCredentialOptions: async () => offered })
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
    await setupLinkIndexes()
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
      lastActiveAt: new Date(),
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
    (await withLinks(await agentConversations().findOne({ sessionId })))?.linkedResources ?? []

  test('a conversation with 50 finished links still links a 51st', async () => {
    const actor = await arrange(50)
    const linked = await bindSessionResource(actor, input)

    expect(linked.key).toBe('github/12/34/56')
    expect(await linksOf(actor.sessionId)).toHaveLength(51)
    expect(
      (await agentConversations().findOne({ sessionId: actor.sessionId }))?.linkedResources,
    ).toBeUndefined()
    expect(await resourceLinks().countDocuments({ sessionId: actor.sessionId })).toBe(51)
  })

  test('separated resources remain searchable, refreshable and removable by key', async () => {
    const actor = await arrange(1)
    const linked = await bindSessionResource(actor, input)
    const parent = await agentConversations().findOne({ sessionId: actor.sessionId })

    if (!parent) throw new Error('Missing test conversation')
    const routed = []

    for await (const match of linkedConversations(linked.key)) routed.push(match.sessionId)
    expect(routed).toContain(actor.sessionId)
    await updateLinkedPull([parent._id], linked.key, { state: 'merged' })
    expect((await linksOf(actor.sessionId)).find((row) => row.id === linked.id)?.state).toBe(
      'merged',
    )
    const result = await getConversations(actor.userId, { teamId: actor.teamId, search: '#56' })

    expect(result.conversations[0]?.linkedResources).toHaveLength(2)
    expect(
      (await getConversations('other', { teamId: actor.teamId, search: '#56' })).conversations,
    ).toHaveLength(0)
    const refreshed = await bindSessionResource(actor, input)

    expect(refreshed.id).toBe(linked.id)
    expect((await linksOf(actor.sessionId)).find((row) => row.id === linked.id)?.state).toBe('open')
    await unlinkSessionResource(actor, linked.key)
    expect((await linksOf(actor.sessionId)).map((row) => row.id)).toEqual(['old-0'])
  })

  test('concurrent additions after migration return one id and preserve existing links', async () => {
    const actor = await arrange(2)
    const first = await bindSessionResource(actor, input)

    await unlinkSessionResource(actor, first.id)
    const links = await Promise.all(
      Array.from({ length: 4 }, () => bindSessionResource(actor, input)),
    )

    expect(new Set(links.map((link) => link.id)).size).toBe(1)
    expect(await linksOf(actor.sessionId)).toHaveLength(3)
  })

  test('an archived parent rejects a late write without migrating its history', async () => {
    const actor = await arrange(1)
    const filter = { sessionId: actor.sessionId }
    const [old] = (await agentConversations().findOne(filter))?.linkedResources ?? []

    if (!old) throw new Error('Missing test link')
    await agentConversations().updateOne(filter, { $set: { archivedAt: new Date() } })
    await expect(storeResource(actor, old)).rejects.toMatchObject({ code: 'not_found' })
    expect(await resourceLinks().countDocuments(filter)).toBe(0)
    expect((await agentConversations().findOne(filter))?.linkedResources).toEqual([old])
  })

  test('the backfill moves every embedded array once and reads ignore a stale one', async () => {
    const actors = [await arrange(3), await arrange(1), await arrange(0)]
    const filters = actors.map(({ sessionId }) => ({ sessionId }))

    expect(await backfillResourceLinks()).toBeGreaterThanOrEqual(2)
    for (const [i, count] of [3, 1, 0].entries()) {
      const parent = await agentConversations().findOne(filters[i]!)

      expect(parent?.linkedResources ?? []).toEqual([])
      expect(parent?.resourceLinkRevision).toBe(count ? 1 : undefined)
      expect(await resourceLinks().countDocuments(filters[i]!)).toBe(count)
    }
    expect((await linksOf(actors[0]!.sessionId)).map((row) => row.id)).toEqual([
      'old-0',
      'old-1',
      'old-2',
    ])
    expect(await backfillResourceLinks()).toBe(0)

    // A replica still on an older release can write the array again during a rollout.
    const [moved] = await linksOf(actors[1]!.sessionId)

    await agentConversations().updateOne(filters[1]!, {
      $push: { linkedResources: { ...moved!, id: 'legacy-copy' } },
    })
    expect((await linksOf(actors[1]!.sessionId)).map((row) => row.id)).toEqual(['old-0'])
    expect(await backfillResourceLinks()).toBe(1)
    expect((await linksOf(actors[1]!.sessionId)).map((row) => row.id)).toEqual(['old-0'])
    expect((await agentConversations().findOne(filters[1]!))?.linkedResources).toBeUndefined()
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
