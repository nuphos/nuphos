import assert from 'node:assert/strict'
import { test } from 'node:test'

import { agentAskText, agentFixLabel, agentProblem } from './agentRowFix.ts'

import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime.ts'
import type { TeamMember } from '../../../types/team.ts'

const members: TeamMember[] = [
  {
    id: 'u-bryan',
    name: 'Bryan',
    email: 'b@example.com',
    username: 'b',
    role: 'ADMINISTRATOR',
    joinedAt: '2025-01-01T00:00:00Z',
  },
  {
    id: 'u-shant',
    name: 'Shant',
    email: 's@example.com',
    username: 's',
    role: 'EDITOR',
    joinedAt: '2025-06-01T00:00:00Z',
  },
]
const managed: RuntimeInstance = {
  id: 'rt-prod',
  provider: 'claude-code',
  label: 'runtime-production-4733',
  status: 'active',
  kind: 'managed',
  createdAt: '2026-01-01T00:00:00Z',
}
const signedOutQuota: RuntimeQuota = {
  runtimeId: 'rt-prod',
  provider: 'claude-code',
  fetchedAt: '2026-01-01T00:00:00Z',
  available: false,
  reason: 'Sign in required',
  windows: [],
}

function local(
  owner: string,
  extra: Partial<NonNullable<RuntimeInstance['local']>>,
): RuntimeInstance {
  return {
    ...managed,
    id: `local_${owner}_d1`,
    kind: 'local',
    local: {
      ownerUserId: owner,
      deviceId: 'd1',
      deviceLabel: 'Build Box',
      online: true,
      signedIn: true,
      ...extra,
    },
  }
}

const viewer = (viewerId: string, isTeamAdmin = false, here = false) => ({
  viewerId,
  isTeamAdmin,
  onThisComputer: () => here,
  members,
})

test('a ready agent has no problem', () => {
  assert.equal(agentProblem(managed, undefined, viewer('u-shant')), null)
  assert.equal(agentProblem(local('u-shant', {}), undefined, viewer('u-shant')), null)
})

test('a signed-out team agent: the administrator signs it in, a member asks them', () => {
  const admin = agentProblem(managed, signedOutQuota, viewer('u-bryan', true))
  const member = agentProblem(managed, signedOutQuota, viewer('u-shant'))

  assert.deepEqual(admin?.fix, { kind: 'signIn', instance: managed })
  assert.deepEqual(member?.fix, { kind: 'ask', name: 'Bryan', runtimeId: 'rt-prod' })
  // The probe's sign-in hint can be wrong, so the agent can still be picked.
  assert.equal(member?.pickable, true)
  assert.equal(agentAskText({ kind: 'ask', name: 'Bryan' }), 'Ask Bryan')
})

test("this computer's signed-out agent signs in as on any other computer and cannot be picked", () => {
  const claude = local('u-shant', { signedIn: false })
  const problem = agentProblem(claude, undefined, viewer('u-shant', false, true))

  assert.deepEqual(problem?.fix, { kind: 'signIn', instance: claude })
  assert.equal(problem?.pickable, false)
  assert.equal(agentFixLabel(problem!.fix), 'Sign in')
  // Only its own Codex signs in with the CLI, which logs Codex in for the terminal too.
  const codex = { ...claude, id: `${claude.id}_codex`, provider: 'codex' as const }

  assert.deepEqual(agentProblem(codex, undefined, viewer('u-shant', false, true))?.fix, {
    kind: 'cli',
  })
})

test("a teammate's signed-out computer is signed in by its owner", () => {
  const problem = agentProblem(local('u-bryan', { signedIn: false }), undefined, viewer('u-shant'))

  // A sign-in, so a conversation can send the ask; a paused computer's ask is only said.
  assert.deepEqual(problem?.fix, { kind: 'ask', name: 'Bryan', runtimeId: 'local_u-bryan_d1' })
})

test('a paused Box says so with nothing to press and can be picked; an offline computer retries', () => {
  const paused = { online: false, box: { provider: 'instabox' as const } }

  // Using it resumes it, so the row repeats the word, offers no action and can still be picked.
  for (const owner of ['u-shant', 'u-bryan']) {
    const problem = agentProblem(local(owner, paused), undefined, viewer('u-shant'))

    assert.equal(problem?.reason, 'Paused')
    assert.equal(problem?.fix, undefined)
    assert.equal(problem?.pickable, true)
  }
  // A managed runtime's pod is a Box no send can wake, so it is offline and retries.
  const pod = agentProblem(
    local('u-shant', { online: false, box: { provider: 'k8s' as const } }),
    undefined,
    viewer('u-shant'),
  )

  assert.equal(pod?.reason, 'Offline')
  const offline = agentProblem(local('u-shant', { online: false }), undefined, viewer('u-shant'))

  assert.equal(offline?.reason, 'Offline')
  assert.deepEqual(offline?.fix, { kind: 'retry' })
  assert.equal(agentFixLabel(offline!.fix!), 'Retry')
})

test('without the member list the ask names no one yet', () => {
  const problem = agentProblem(managed, signedOutQuota, { ...viewer('u-shant'), members: null })

  assert.deepEqual(problem?.fix, { kind: 'ask', name: null, runtimeId: 'rt-prod' })
  assert.equal(agentAskText({ kind: 'ask', name: null }), 'Ask an administrator')
})

test('OpenCode on your own computer signs in with the runtime sign-in, not settings', () => {
  const opencode = { ...local('u-shant', { signedIn: false }), id: 'local_u-shant_d1_opencode' }

  assert.deepEqual(agentProblem(opencode, undefined, viewer('u-shant', false, true))?.fix, {
    kind: 'signIn',
    instance: opencode,
  })
})
