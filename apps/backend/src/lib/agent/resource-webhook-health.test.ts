import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { invalidateInstallationToken } from '@/lib/byos/github'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useGithubAppAuth } from '@/lib/test/doubles/github-app-auth'
import { useGithubHttp } from '@/lib/test/doubles/github-http'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useThreadQueue } from '@/lib/test/doubles/thread-queue'

import { routeResourceWebhook } from './resource-webhook'

let linked = true
let updates: unknown[][] = []
let requested: string[] = []
let checkConclusion = 'failure'
let reviewPages: { user: { login: string }; state: string }[][] = []
const head = 'a'.repeat(40)
const key = 'github/12/34/56'
// Two conversations link the PR; the installation's list now names only the first one's owner.
const kept = new ObjectId()
const linkedBy = (_id: ObjectId, userId: string) => ({
  _id,
  sessionId: _id.toHexString(),
  userId,
  teamId: new ObjectId().toHexString(),
  credentialAccess: { githubInstallationIds: ['12'] },
  linkedResources: [{ id: 'r', key, provider: 'github', integrationId: '12', state: 'merged' }],
})

const parents = [linkedBy(kept, 'kept-owner'), linkedBy(new ObjectId(), 'removed-owner')]

useAgentDb({
  resourceLinks: () => ({
    // Whether any tag links a PR of the repository, for a status's commit.
    findOne: async () => (linked ? { conversationId: kept } : null),
    find: () => ({
      async *[Symbol.asyncIterator]() {
        if (!linked) return
        for (const parent of parents)
          yield {
            conversationId: parent._id,
            sessionId: parent.sessionId,
            teamId: parent.teamId,
            resource: parent.linkedResources[0],
          }
      },
    }),
    updateMany: async (...args: unknown[]) => {
      updates.push(args)

      return { modifiedCount: 1 }
    },
  }),
  agentConversations: () => ({
    findOne: async (filter: { _id: ObjectId }) =>
      parents.find((parent) => parent._id.equals(filter._id)) ?? null,
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
useByosAccount({
  findGithubInstallation: async () => ({
    installationId: 12,
    access: { memberAllowList: ['kept-owner'], updatedAt: new Date(), updatedBy: 'admin' },
  }),
})
// No session is woken in these tests.
useThreadQueue({ enqueueResourceTurn: async () => {} })
useGithubAppAuth({ generateAppJwt: () => 'test-jwt' })
useGithubHttp({
  githubFetch: async (url) => {
    requested.push(url.replace(/^https:\/\/api\.github\.com/, ''))
    if (url.includes('/access_tokens'))
      return Response.json({ token: 'test-token', expires_at: '2099-01-01T00:00:00Z' })
    if (url.includes('/check-runs'))
      return Response.json({
        check_runs: [
          { id: 1, name: 'build', conclusion: 'success' },
          { id: 2, name: 'test', conclusion: checkConclusion },
        ],
      })
    if (url.endsWith('/status')) return Response.json({ state: 'pending', total_count: 0 })
    if (url.includes('/reviews'))
      return Response.json(reviewPages[Number(new URL(url).searchParams.get('page')) - 1] ?? [])
    // A fork head is on no branch here, so the commit lookup finds no PR.
    if (url.endsWith(`/commits/${head}/pulls`)) return Response.json([])
    if (url.includes('/pulls?state=open'))
      return Response.json([
        { number: 55, state: 'open', head: { sha: 'b'.repeat(40) } },
        { number: 56, state: 'open', head: { sha: head } },
      ])

    return Response.json({ state: 'open', mergeable_state: 'clean', head: { sha: 'a'.repeat(40) } })
  },
})
beforeEach(() => {
  invalidateInstallationToken(12)
  linked = true
  updates = []
  requested = []
  checkConclusion = 'failure'
  reviewPages = []
})

const suite = (conclusion: string) => ({
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  action: 'completed',
  check_suite: { status: 'completed', conclusion, pull_requests: [{ number: 56 }] },
})
const review = (state: string) => ({ user: { login: 'reviewer' }, state })
const healthUpdate = (health: string | null) => [
  { conversationId: { $in: [kept] }, 'resource.key': 'github/12/34/56' },
  { $set: { 'resource.health': health } },
]

test('a failed CI run turns a linked PR tag red, only where its integration is still usable', async () => {
  await routeResourceWebhook('check_suite', suite('failure'), 'delivery-1')
  expect(updates).toEqual([healthUpdate('checks_failed')])
  expect(requested).toContain('/repos/acme/app/pulls/56')
  expect(requested).toContain(
    `/repos/acme/app/commits/${'a'.repeat(40)}/check-runs?filter=latest&per_page=100`,
  )
})

test('a green re-run clears it', async () => {
  checkConclusion = 'success'
  await routeResourceWebhook('check_suite', suite('success'), 'delivery-2')
  expect(updates).toEqual([healthUpdate(null)])
})

test('a PR nobody linked costs no GitHub lookups', async () => {
  linked = false
  await routeResourceWebhook('check_suite', suite('failure'), 'delivery-3')
  expect(updates).toEqual([])
  expect(requested).toEqual([])
})

test('a merge stores the state and drops any stale health', async () => {
  await routeResourceWebhook(
    'pull_request',
    {
      installation: { id: 12 },
      repository: { id: 34, full_name: 'acme/app' },
      action: 'closed',
      pull_request: { number: 56, state: 'closed', merged: true },
    },
    'delivery-4',
  )
  expect(updates).toEqual([
    [
      { conversationId: { $in: [kept] }, 'resource.key': 'github/12/34/56' },
      {
        $set: { 'resource.state': 'merged', 'resource.draft': false, 'resource.health': null },
      },
    ],
  ])
})

test('a fork PR, whose suite lists no PRs, is found from its head commit', async () => {
  const fork = suite('failure')

  await routeResourceWebhook(
    'check_suite',
    { ...fork, check_suite: { ...fork.check_suite, pull_requests: [], head_sha: head } },
    'delivery-5',
  )
  expect(requested).toContain('/repos/acme/app/pulls?state=open&per_page=100&page=1')
  expect(updates).toEqual([healthUpdate('checks_failed')])
})

test('an approval past the first page of reviews clears requested changes', async () => {
  checkConclusion = 'success'
  reviewPages = [Array.from({ length: 100 }, () => review('CHANGES_REQUESTED'))]
  await routeResourceWebhook('check_suite', suite('success'), 'delivery-6')
  expect(updates).toEqual([healthUpdate('changes_requested')])

  updates = []
  reviewPages.push([review('APPROVED')])
  await routeResourceWebhook('check_suite', suite('success'), 'delivery-7')
  expect(updates).toEqual([healthUpdate(null)])
  expect(requested).toContain('/repos/acme/app/pulls/56/reviews?per_page=100&page=2')
})
