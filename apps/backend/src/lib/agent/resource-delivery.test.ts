import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosGithub } from '@/lib/test/doubles/byos-github'
import { useGithubHttp } from '@/lib/test/doubles/github-http'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useThreadQueue } from '@/lib/test/doubles/thread-queue'

import { routeResourceWebhook } from './resource-webhook'

import type { ResourceTurn } from './resource-webhook'

let queued: ResourceTurn[] = []
let fail = false
let lookups: string[] = []
let permission: { status: number; permission?: string } = { status: 200, permission: 'write' }
let repoLinked = true
let stateUpdates: unknown[] = []

type CommitPull = { number: number; state: string; head: { sha: string } }
const openPull: CommitPull = { number: 56, state: 'open', head: { sha: 'a'.repeat(40) } }

type CheckRun = { id: number; name: string; status: string; conclusion: string | null }
const backend: CheckRun = { id: 1, name: 'Backend', status: 'completed', conclusion: 'success' }

// The head's CI as the health read sees it; a council status failed on it.
let checkRuns: CheckRun[] = [backend]
let statuses = [{ id: 9, context: 'openab/council', state: 'failure' }]
let commitPulls: { status: number; pulls: CommitPull[] } = { status: 200, pulls: [openPull] }
const conversationId = new ObjectId()
const conversation = {
  _id: conversationId,
  sessionId: 'session',
  userId: 'owner',
  teamId: new ObjectId().toHexString(),
  credentialAccess: { githubInstallationIds: ['12'] },
  linkedResources: [
    {
      id: 'binding',
      key: 'github/12/34/56',
      provider: 'github',
      integrationId: '12',
      state: 'open',
    },
  ],
}
let conversations = [conversation]
const payload = {
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  action: 'synchronize',
  pull_request: { number: 56 },
}

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
useByosAccount({ findGithubInstallation: async () => ({ installationId: 12 }) })
useAgentDb({
  resourceLinks: () => ({
    updateMany: (...args: unknown[]) => {
      stateUpdates.push(args)

      return Promise.resolve({ modifiedCount: 1 })
    },
    findOne: async (filter: unknown) => {
      expect(filter).toEqual({ 'resource.key': { $regex: '^github/12/34/' } })

      return repoLinked ? { resource: conversation.linkedResources[0] } : null
    },
    find: (filter: unknown) => {
      expect(filter).toEqual({ 'resource.key': 'github/12/34/56' })

      return {
        async *[Symbol.asyncIterator]() {
          for (const linked of conversations)
            yield {
              conversationId: linked._id,
              sessionId: linked.sessionId,
              teamId: linked.teamId,
              resource: linked.linkedResources[0],
            }
        },
      }
    },
  }),
  agentConversations: () => ({
    findOne: async (filter: { sessionId: string }) =>
      conversations.find((linked) => linked.sessionId === filter.sessionId) ?? null,
  }),
})
useThreadQueue({
  enqueueResourceTurn: async (data) => {
    if (fail) throw new Error('queue unavailable')
    queued.push(data)
  },
})
useByosGithub({ getInstallationToken: async () => ({ token: 'token', expiresAt: new Date() }) })
useGithubHttp({
  githubFetch: async (url) => {
    // The lookups that decide who wakes; health reads are covered in resource-webhook-health.test.ts.
    if (url.includes('/collaborators/') || /\/commits\/[0-9a-f]{40}\/pulls$/.test(url))
      lookups.push(url)
    if (url.endsWith('/pulls'))
      return Response.json(commitPulls.pulls, { status: commitPulls.status })
    if (url.endsWith('/pulls/56')) return Response.json(openPull)
    if (url.includes('/reviews')) return Response.json([])
    if (url.includes('/check-runs')) return Response.json({ check_runs: checkRuns })
    if (url.endsWith('/status'))
      return Response.json({ state: 'failure', total_count: statuses.length, statuses })

    return Response.json({ permission: permission.permission }, { status: permission.status })
  },
})
beforeEach(() => {
  queued = []
  fail = false
  lookups = []
  permission = { status: 200, permission: 'write' }
  conversations = [conversation]
  repoLinked = true
  stateUpdates = []
  commitPulls = { status: 200, pulls: [openPull] }
  checkRuns = [backend]
  statuses = [{ id: 9, context: 'openab/council', state: 'failure' }]
})

test('redelivery has the same durable job identity while a new delivery is distinct', async () => {
  await routeResourceWebhook('pull_request', payload, 'delivery-1')
  await routeResourceWebhook('pull_request', payload, 'delivery-1')
  await routeResourceWebhook('pull_request', payload, 'delivery-2')
  expect(queued).toHaveLength(3)
  expect(queued[0]?.messageId).toBe(queued[1]?.messageId)
  expect(queued[0]?.messageId).not.toBe(queued[2]?.messageId)
})
test('queue failure is not acknowledged as delivery', async () => {
  fail = true
  await expect(routeResourceWebhook('pull_request', payload, 'delivery')).rejects.toThrow(
    'queue unavailable',
  )
})
test('missing delivery IDs cannot route a matching event', async () => {
  await expect(routeResourceWebhook('pull_request', payload, '')).rejects.toThrow('delivery ID')
  expect(queued).toHaveLength(0)
})

test('a merged PR wakes on the event that closed it, not on late CI or redeliveries', async () => {
  conversations = [
    {
      ...conversation,
      linkedResources: [{ ...conversation.linkedResources[0]!, state: 'merged' }],
    },
  ]
  await routeResourceWebhook('pull_request', { ...payload, action: 'opened' }, 'replayed')
  await routeResourceWebhook(
    'check_suite',
    {
      ...payload,
      action: 'completed',
      check_suite: { pull_requests: [{ number: 56 }], status: 'completed', conclusion: 'success' },
    },
    'late-ci',
  )
  expect(queued).toHaveLength(0)
  await routeResourceWebhook(
    'pull_request',
    { ...payload, action: 'closed', pull_request: { number: 56, state: 'closed', merged: true } },
    'merge',
  )
  expect(queued.map((turn) => turn.summary)).toEqual(['GitHub pull_request.closed.'])
})

test('a merge records when it happened on every linked tag', async () => {
  await routeResourceWebhook(
    'pull_request',
    {
      ...payload,
      action: 'closed',
      pull_request: {
        number: 56,
        state: 'closed',
        merged: true,
        merged_at: '2026-10-29T03:12:00Z',
      },
    },
    'delivery',
  )
  expect(stateUpdates[0]).toEqual([
    { conversationId: { $in: [conversationId] }, 'resource.key': 'github/12/34/56' },
    {
      $set: {
        'resource.state': 'merged',
        'resource.draft': false,
        'resource.health': null,
        'resource.mergedAt': '2026-10-29T03:12:00Z',
      },
    },
  ])
})

test('a PR turned into a draft and back marks every linked tag, keeping its health', async () => {
  for (const [action, draft] of [
    ['converted_to_draft', true],
    ['ready_for_review', false],
  ] as const) {
    stateUpdates = []
    await routeResourceWebhook(
      'pull_request',
      { ...payload, action, pull_request: { number: 56, state: 'open', draft } },
      'delivery',
    )
    expect(stateUpdates[0]).toEqual([
      { conversationId: { $in: [conversationId] }, 'resource.key': 'github/12/34/56' },
      { $set: { 'resource.state': 'open', 'resource.draft': draft } },
    ])
  }
})

test('a PR the merge queue removes wakes its linked session', async () => {
  const dequeue = (reason: string, state: string, sender: { type: string; login: string }) =>
    routeResourceWebhook(
      'pull_request',
      { ...payload, action: 'dequeued', reason, pull_request: { number: 56, state }, sender },
      `delivery-${reason}`,
    )
  const queue = { type: 'Bot', login: 'github-merge-queue[bot]' }
  const maintainer = { type: 'User', login: 'maintainer' }

  await dequeue('CI_FAILURE', 'open', queue)
  await dequeue('MERGE_CONFLICT', 'open', queue)
  // Someone reordering the queue, and a merge, which its own closed event reports.
  await dequeue('MANUAL', 'open', maintainer)
  await dequeue('MERGE', 'closed', maintainer)
  expect(queued.map((turn) => turn.summary)).toEqual([
    'GitHub pull_request.dequeued (CI_FAILURE).',
    'GitHub pull_request.dequeued (MERGE_CONFLICT).',
  ])
})

const issue = {
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  sender: { type: 'User', login: 'maintainer' },
  issue: { number: 56, state: 'open' },
}

test('a linked issue wakes when it is assigned or closed, and closing marks its tag', async () => {
  await routeResourceWebhook('issues', { ...issue, action: 'assigned' }, 'assign')
  expect(stateUpdates).toHaveLength(0)
  await routeResourceWebhook(
    'issues',
    { ...issue, action: 'closed', issue: { number: 56, state: 'closed' } },
    'close',
  )
  expect(queued.map((turn) => turn.summary)).toEqual([
    'GitHub issues.assigned.',
    'GitHub issues.closed.',
  ])
  expect(stateUpdates).toEqual([
    [
      { conversationId: { $in: [conversationId] }, 'resource.key': 'github/12/34/56' },
      { $set: { 'resource.state': 'closed', 'resource.draft': false, 'resource.health': null } },
    ],
  ])
})

test('a closed issue stays quiet until it is reopened', async () => {
  conversations = [
    {
      ...conversation,
      linkedResources: [{ ...conversation.linkedResources[0]!, state: 'closed' }],
    },
  ]
  await routeResourceWebhook('issues', { ...issue, action: 'assigned' }, 'assign')
  expect(queued).toHaveLength(0)
  await routeResourceWebhook('issues', { ...issue, action: 'reopened' }, 'reopen')
  expect(queued.map((turn) => turn.summary)).toEqual(['GitHub issues.reopened.'])
  expect(stateUpdates[0]).toEqual([
    { conversationId: { $in: [conversationId] }, 'resource.key': 'github/12/34/56' },
    { $set: { 'resource.state': 'open', 'resource.draft': false } },
  ])
})

const review = {
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  action: 'submitted',
  sender: { type: 'User', login: 'octo cat' },
  pull_request: { number: 56 },
}

test('reviewers who cannot push, or whose permission is unknown, do not wake a session', async () => {
  for (const denied of [
    { status: 200, permission: 'read' },
    { status: 200, permission: 'none' },
    { status: 404 },
    { status: 502 },
  ]) {
    permission = denied
    await routeResourceWebhook('pull_request_review', review, 'delivery')
  }
  expect(queued).toHaveLength(0)
  expect(lookups[0]).toBe(
    'https://api.github.com/repos/acme/app/collaborators/octo%20cat/permission',
  )
})
test('reviewers with write or admin wake a session', async () => {
  for (const allowed of ['write', 'admin']) {
    permission = { status: 200, permission: allowed }
    await routeResourceWebhook('pull_request_review', review, `delivery-${allowed}`)
  }
  expect(queued).toHaveLength(2)
})
test('one delivery looks up the sender once across every linked conversation', async () => {
  conversations = [conversation, { ...conversation, sessionId: 'other' }]
  await routeResourceWebhook('pull_request_review', review, 'delivery')
  expect(lookups).toHaveLength(1)
  expect(queued.map((turn) => turn.sessionId)).toEqual(['session', 'other'])
})
test('pushes and CI results do not need a permission lookup', async () => {
  await routeResourceWebhook('pull_request', payload, 'delivery')
  expect(lookups).toHaveLength(0)
  expect(queued).toHaveLength(1)
})

const sha = 'a'.repeat(40)
const status = {
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  sha,
  state: 'failure',
  context: 'openab/council',
  sender: { type: 'Bot', login: 'opencodezebra[bot]' },
}

test('a finished commit status wakes the linked PR that holds the commit', async () => {
  await routeResourceWebhook('status', status, 'delivery')
  expect(lookups).toEqual([`https://api.github.com/repos/acme/app/commits/${sha}/pulls`])
  expect(queued).toHaveLength(1)
  expect(queued[0]?.summary).toBe('GitHub CI finished on aaaaaaa: failed (openab/council).')
})
test("a fork PR's finished check suite, which lists no PRs, wakes it from its head commit", async () => {
  await routeResourceWebhook(
    'check_suite',
    {
      installation: { id: 12 },
      repository: { id: 34, full_name: 'acme/app' },
      action: 'completed',
      check_suite: { pull_requests: [], status: 'completed', conclusion: 'failure', head_sha: sha },
    },
    'delivery',
  )
  expect(lookups).toEqual([`https://api.github.com/repos/acme/app/commits/${sha}/pulls`])
  expect(queued.map((turn) => turn.summary)).toEqual([
    'GitHub CI finished on aaaaaaa: failed (openab/council).',
  ])
})
test('statuses ask GitHub nothing unless the repository has a linked PR', async () => {
  repoLinked = false
  await routeResourceWebhook('status', status, 'delivery')
  expect(lookups).toHaveLength(0)
  expect(queued).toHaveLength(0)
})
test('a failed commit-to-PR lookup wakes nobody', async () => {
  commitPulls = { status: 502, pulls: [] }
  await routeResourceWebhook('status', status, 'delivery')
  expect(queued).toHaveLength(0)
})
test('bot reviews wake without a permission lookup', async () => {
  await routeResourceWebhook(
    'pull_request_review',
    { ...review, sender: { type: 'Bot', login: 'opencodezebra[bot]' } },
    'delivery',
  )
  expect(lookups).toHaveLength(0)
  expect(queued).toHaveLength(1)
})
test('statuses do not wake merged PRs or PRs whose head moved past the commit', async () => {
  commitPulls = {
    status: 200,
    pulls: [
      { number: 56, state: 'closed', head: { sha } },
      { number: 56, state: 'open', head: { sha: 'b'.repeat(40) } },
    ],
  }
  await routeResourceWebhook('status', status, 'delivery')
  expect(queued).toHaveLength(0)
})

const suite = {
  installation: { id: 12 },
  repository: { id: 34, full_name: 'acme/app' },
  action: 'completed',
  check_suite: { pull_requests: [{ number: 56 }], status: 'completed', conclusion: 'success' },
}

test('the suites of one push wake the session once, when the last of them finishes', async () => {
  statuses = []
  checkRuns = [backend, { id: 2, name: 'Desktop', status: 'in_progress', conclusion: null }]
  await routeResourceWebhook('check_suite', suite, 'delivery-1')
  expect(queued).toHaveLength(0)

  checkRuns = [backend, { id: 2, name: 'Desktop', status: 'completed', conclusion: 'success' }]
  await routeResourceWebhook('check_suite', suite, 'delivery-2')
  await routeResourceWebhook('check_suite', suite, 'delivery-3')
  expect(queued.map((turn) => turn.summary)).toEqual([
    'GitHub CI finished on aaaaaaa: passed.',
    'GitHub CI finished on aaaaaaa: passed.',
  ])
  // Both suites settle the same result, so the queue keeps one turn.
  expect(new Set(queued.map((turn) => turn.messageId)).size).toBe(1)
})
test('a pending commit status keeps CI unsettled', async () => {
  statuses = [{ id: 9, context: 'openab/council', state: 'pending' }]
  await routeResourceWebhook('check_suite', suite, 'delivery')
  expect(queued).toHaveLength(0)
})
test('a re-run that settles again wakes the session again', async () => {
  statuses = []
  checkRuns = [{ ...backend, conclusion: 'failure' }]
  await routeResourceWebhook('check_suite', suite, 'delivery-1')
  checkRuns = [{ ...backend, id: 3 }]
  await routeResourceWebhook('check_suite', suite, 'delivery-2')
  expect(queued.map((turn) => turn.summary)).toEqual([
    'GitHub CI finished on aaaaaaa: failed (Backend).',
    'GitHub CI finished on aaaaaaa: passed.',
  ])
  expect(new Set(queued.map((turn) => turn.messageId)).size).toBe(2)
})
