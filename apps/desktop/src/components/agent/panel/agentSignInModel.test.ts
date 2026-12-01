import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ASK_OPEN_MS,
  askState,
  lastSentText,
  localRuntimeOwner,
  signInRoute,
} from './agentSignInModel.ts'

import type { Message } from './model.ts'
import type { RuntimeInstance } from '../../../types/runtime.ts'
import type { TeamMember } from '../../../types/team.ts'

const managed: RuntimeInstance = {
  id: 'runtime-production-4733',
  provider: 'claude-code',
  label: 'runtime-production-4733',
  status: 'active',
  kind: 'managed',
  createdAt: '2026-01-01T00:00:00Z',
}

function member(id: string, role: TeamMember['role'], joinedAt: string): TeamMember {
  return { id, name: `Name ${id}`, email: `${id}@example.com`, username: id, role, joinedAt }
}

const members = [
  member('u-late-admin', 'ADMINISTRATOR', '2026-03-01T00:00:00Z'),
  member('u-editor', 'EDITOR', '2026-01-01T00:00:00Z'),
  member('u-first-admin', 'ADMINISTRATOR', '2026-02-01T00:00:00Z'),
]

const base = {
  runtimeId: managed.id,
  viewerId: 'u-editor',
  isTeamAdmin: false,
  onThisComputer: false,
  instance: managed,
  members,
}

test('an administrator signs a team agent in right from the card', () => {
  assert.deepEqual(signInRoute({ ...base, isTeamAdmin: true }), {
    kind: 'dialog',
    instance: managed,
  })
})

test('a member is told which administrator to ask', () => {
  assert.deepEqual(signInRoute(base), { kind: 'ask', name: 'Name u-first-admin' })
  assert.deepEqual(signInRoute({ ...base, members: null }), { kind: 'ask', name: null })
})

test('a development agent has no sign-in to start, so the settings button stays', () => {
  const development = { ...managed, kind: 'development' as const }

  assert.deepEqual(signInRoute({ ...base, isTeamAdmin: true, instance: development }), {
    kind: 'none',
  })
})

test("a member's own computer is theirs to sign in; anyone else asks them", () => {
  const runtimeId = 'local_u-editor_dev-1'
  const instance = { ...managed, id: runtimeId, kind: 'local' as const }

  assert.equal(localRuntimeOwner(runtimeId), 'u-editor')
  assert.deepEqual(signInRoute({ ...base, runtimeId, instance }), { kind: 'dialog', instance })
  assert.deepEqual(
    signInRoute({ ...base, runtimeId, instance, viewerId: 'u-first-admin', isTeamAdmin: true }),
    { kind: 'ask', name: 'Name u-editor' },
  )
})

test('a Box handed to a new owner is theirs to sign in; its first owner asks them', () => {
  const runtimeId = 'local_u-late-admin_box-1'
  const instance = {
    ...managed,
    id: runtimeId,
    kind: 'local' as const,
    local: { ownerUserId: 'u-editor', deviceId: 'box-1', deviceLabel: 'Box', signedIn: false },
  }

  assert.deepEqual(signInRoute({ ...base, runtimeId, instance }), { kind: 'dialog', instance })
  assert.deepEqual(signInRoute({ ...base, runtimeId, instance, viewerId: 'u-late-admin' }), {
    kind: 'ask',
    name: 'Name u-editor',
  })
})

test("this computer's agent signs in through its own CLI", () => {
  const route = (runtimeId: string) => signInRoute({ ...base, runtimeId, onThisComputer: true })

  assert.deepEqual(route('local_u-editor_dev-1'), { kind: 'cli', provider: 'claude-code' })
  assert.deepEqual(route('local_u-editor_dev-1_codex'), { kind: 'cli', provider: 'codex' })
})

test("an ended sign-in on this computer is renewed by the CLI's own login, which runs anywhere", () => {
  const runtimeId = 'local_u-editor_dev-1_codex'
  const instance = {
    ...managed,
    id: runtimeId,
    kind: 'local' as const,
    local: {
      ownerUserId: 'u-editor',
      deviceId: 'dev-1',
      deviceLabel: 'Mac',
      signedIn: false,
      signInEnded: true as const,
    },
  }

  // A computer whose runtime cannot sign in (a path with spaces) still signs in here.
  assert.deepEqual(signInRoute({ ...base, runtimeId, instance, onThisComputer: true }), {
    kind: 'cli',
    provider: 'codex',
  })
})

test('local Antigravity opens its runtime sign-in and waits for the runtime to be listed', () => {
  const runtimeId = 'local_u-editor_dev-1_antigravity'
  const instance: RuntimeInstance = {
    ...managed,
    id: runtimeId,
    kind: 'local',
    provider: 'antigravity',
  }
  const input = { ...base, runtimeId, onThisComputer: true }

  assert.deepEqual(signInRoute({ ...input, instance }), { kind: 'dialog', instance })
  assert.deepEqual(signInRoute({ ...input, instance: undefined }), { kind: 'none' })
})

test('Grok Build on this computer signs in with the runtime sign-in, as in settings', () => {
  const runtimeId = 'local_u-editor_dev-1_grok'
  const instance = { ...managed, id: runtimeId, kind: 'local' as const }

  // It has no CLI sign-in here, and a card with nothing to press was the old answer.
  assert.deepEqual(signInRoute({ ...base, runtimeId, instance, onThisComputer: true }), {
    kind: 'dialog',
    instance,
  })
})

test("an added agent on this computer signs in through the runtime, not the default agent's CLI", () => {
  const runtimeId = 'local_u-editor_dev-1_claude-code_i2'
  const instance = {
    ...managed,
    id: runtimeId,
    kind: 'local' as const,
    local: {
      ownerUserId: 'u-editor',
      deviceId: 'dev-1',
      deviceLabel: 'Mac',
      instanceId: 'i2',
      signedIn: false,
    },
  }

  assert.deepEqual(signInRoute({ ...base, runtimeId, instance, onThisComputer: true }), {
    kind: 'dialog',
    instance,
  })
})

test('the last message you sent is what gets resent', () => {
  const messages = [
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'first' }] },
    { id: '2', role: 'user', parts: [{ type: 'text', text: ' ello ' }] },
    { id: '3', role: 'assistant', parts: [{ type: 'text', text: 'Turn failed.' }] },
  ] as unknown as Message[]

  assert.equal(lastSentText(messages), 'ello')
  assert.equal(lastSentText([]), null)
  assert.equal(
    lastSentText([
      { id: '4', role: 'user', turnKind: 'plan-approval', parts: [] },
    ] as unknown as Message[]),
    null,
  )
})

const ask = {
  runtimeId: managed.id,
  requesterId: 'u-editor',
  requesterName: 'Shant',
  askedUserIds: ['u-first-admin', 'u-late-admin'],
  askedName: 'Bryan',
  askedAt: '2026-10-29T10:00:00Z',
}
const askedAt = Date.parse(ask.askedAt)
const reply = (createdAt: number): Message => ({
  id: `a-${createdAt}`,
  role: 'assistant',
  parts: [{ type: 'text', text: 'Done.' }],
  createdAt,
})

test('the requester sees their ask, the asked see the sign-in, anyone else nothing', () => {
  assert.equal(askState(ask, 'u-editor', [], askedAt + 1), 'requester')
  assert.equal(askState(ask, 'u-late-admin', [], askedAt + 1), 'asked')
  assert.equal(askState(ask, 'u-other', [], askedAt + 1), null)
  assert.equal(askState(undefined, 'u-editor', []), null)
  assert.equal(askState(ask, undefined, []), null)
})

test('an ask ends when the agent answers after it, or when the queue would drop its message', () => {
  assert.equal(askState(ask, 'u-editor', [reply(askedAt - 1)], askedAt + 1), 'requester')
  assert.equal(askState(ask, 'u-editor', [reply(askedAt + 5)], askedAt + 10), null)
  assert.equal(askState(ask, 'u-first-admin', [], askedAt + ASK_OPEN_MS), null)
})

test("a computer's managers sign its agent in; those who only use it ask the owner", () => {
  const runtimeId = 'local_u-late-admin_mac-1'
  const instance: RuntimeInstance = {
    ...managed,
    id: runtimeId,
    kind: 'local',
    local: { ownerUserId: 'u-late-admin', deviceId: 'mac-1', deviceLabel: 'Mac', signedIn: false },
  }
  const route = (viewerId: string, managesIt: boolean) =>
    signInRoute({
      ...base,
      runtimeId,
      viewerId,
      instance,
      manages: (deviceId) => managesIt && deviceId === 'mac-1',
    })

  assert.deepEqual(route('u-editor', true), { kind: 'dialog', instance })
  assert.deepEqual(route('u-editor', false), { kind: 'ask', name: 'Name u-late-admin' })
  assert.deepEqual(route('u-late-admin', false), { kind: 'dialog', instance })
  // Managing another computer is no reason to sign this one in.
  assert.deepEqual(
    signInRoute({ ...base, runtimeId, instance, manages: (deviceId) => deviceId === 'other' }),
    { kind: 'ask', name: 'Name u-late-admin' },
  )
})

test('a manager signs in even before the agent is listed, reading its computer from the id', () => {
  assert.deepEqual(
    signInRoute({
      ...base,
      runtimeId: 'local_u-late-admin_mac-1',
      instance: undefined,
      manages: (deviceId) => deviceId === 'mac-1',
    }),
    { kind: 'none' },
  )
  assert.deepEqual(
    signInRoute({
      ...base,
      runtimeId: 'local_u-late-admin_mac-1',
      instance: undefined,
      manages: () => false,
    }),
    { kind: 'ask', name: 'Name u-late-admin' },
  )
})
