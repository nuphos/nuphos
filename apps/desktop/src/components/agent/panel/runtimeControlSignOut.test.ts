import assert from 'node:assert/strict'
import test from 'node:test'

import {
  noAgentToRun,
  pausedBoxLabel,
  runtimeControlSendBlock,
  runtimeGone,
  selectedAgentName,
  selectedAgentReachability,
  shouldSwitchAgent,
  wasDeletedFreeBox,
} from './runtimeControlSignOut.ts'

import type { RuntimeControl } from './RuntimeSelector'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'

const id = 'local:u:box1:claude-code'
const noop = (_id: string) => {
  /* picking is not under test */
}

function control(
  local: Partial<NonNullable<RuntimeInstance['local']>> | undefined,
  quota?: Partial<RuntimeQuota>,
  kind: RuntimeInstance['kind'] = local ? 'local' : 'external',
): RuntimeControl {
  return {
    value: { id, provider: 'claude-code', label: 'Claude Code' },
    options: [
      {
        id,
        provider: 'claude-code',
        label: 'Claude Code',
        status: 'active',
        kind,
        createdAt: '',
        ...(local ? { local: { deviceLabel: 'Box 1', signedIn: true, ...local } } : {}),
      } as RuntimeInstance,
    ],
    quotas: quota ? new Map([[id, quota as RuntimeQuota]]) : undefined,
    onSelect: noop,
  }
}

test('green: an online Box with a signed-in agent sends', () => {
  assert.equal(selectedAgentReachability(control({ online: true })), 'ready')
  assert.equal(runtimeControlSendBlock(control({ online: true })), null)
})

test('yellow: a signed-out agent on an online Box cannot send', () => {
  const signedOut = control({ online: true, signedIn: false })

  assert.equal(selectedAgentReachability(signedOut), 'signIn')
  assert.equal(runtimeControlSendBlock(signedOut), 'The runtime needs to sign in')
})

test('a refused sign-in is shown as signed out, but a message can still try it again', () => {
  const refused = control({ online: true, signedIn: false, signInRefused: true })

  assert.equal(selectedAgentReachability(refused), 'signIn')
  assert.equal(runtimeControlSendBlock(refused), null)
})

test('red: an agent on a computer that is away cannot send, whatever its sign-in', () => {
  const offline = control({ online: false, signedIn: false })

  assert.equal(selectedAgentReachability(offline), 'offline')
  assert.equal(runtimeControlSendBlock(offline), 'Its computer is offline')
})

test('a paused Box is not offline: the send resumes it, so nothing stops the message', () => {
  // All the runtime list says about a Box that is not connected is who provides it; the
  // machine's own state lives in the device list, which the composer never reads. Any Box
  // that is away is resumed by a send (box-wake.ts), whichever state it is parked in.
  const paused = control({ online: false, signedIn: false, box: { provider: 'instabox' } })

  // No dot, no banner of its own and no block: the composer only says it is paused.
  assert.equal(selectedAgentReachability(paused), null)
  assert.equal(runtimeControlSendBlock(paused), null)
  assert.equal(shouldSwitchAgent(paused), false)
  // A managed runtime's pod is a Box the send cannot bring back, so it stays offline.
  const pod = control({ online: false, signedIn: false, box: { provider: 'k8s' } })

  assert.equal(selectedAgentReachability(pod), 'offline')
  assert.equal(runtimeControlSendBlock(pod), 'Its computer is offline')
})

test('the usage probe sign-in guess never makes an agent yellow or blocks it', () => {
  const probeOnly = { available: false, reason: 'Sign in required' }

  for (const agent of [
    control(undefined, probeOnly, 'external'),
    control(undefined, probeOnly, 'external'),
    control({ online: true }, probeOnly),
  ]) {
    assert.notEqual(selectedAgentReachability(agent), 'signIn')
    assert.equal(runtimeControlSendBlock(agent), null)
  }
})

test('an agent without a Box has no dot and is not blocked', () => {
  assert.equal(selectedAgentReachability(control(undefined)), null)
  assert.equal(runtimeControlSendBlock(control(undefined)), null)
})

test('a signed-out agent is named with its computer, not as the computer', () => {
  assert.equal(selectedAgentName(control({ signedIn: false })), 'Claude Code on Box 1')
  assert.equal(
    selectedAgentName(control({ signedIn: false, agentLabel: 'Reviewer' })),
    'Reviewer on Box 1',
  )
  assert.equal(selectedAgentName(control(undefined)), 'Claude Code')
  assert.equal(selectedAgentName({ value: null }), 'The runtime')
  // On a computer with two accounts the account is shown, unless a person named the agent.
  const account = { accountLabel: 'Claude Code · sam@example.com' }

  assert.equal(
    selectedAgentName(control({ signedIn: false, ...account, agentLabel: 'Reviewer' })),
    'Reviewer on Box 1',
  )
  assert.equal(
    selectedAgentName(control({ signedIn: false, ...account, agentLabel: 'Claude Code 2' })),
    'Claude Code · sam@example.com on Box 1',
  )
})

const agent = (over: Partial<RuntimeInstance> = {}): RuntimeInstance => ({
  id,
  provider: 'claude-code',
  label: 'Claude Code',
  status: 'active',
  kind: 'development',
  createdAt: '2026-11-05T00:00:00Z',
  ...over,
})

test('sending sets up an agent only when the team surely has none to run', () => {
  assert.equal(noAgentToRun([], false, null), true)
  assert.equal(noAgentToRun([agent({ status: 'disabled' })], false, null), true)
  assert.equal(noAgentToRun([agent({ deletion: { state: 'deleting' } })], false, null), true)
  const local = { ownerUserId: 'u', deviceId: 'box1', deviceLabel: 'Mac' }

  assert.equal(noAgentToRun([agent({ local: { ...local, signedIn: false } })], false, null), true)
  assert.equal(noAgentToRun([agent({ local: { ...local, online: false } })], false, null), true)
  assert.equal(noAgentToRun([agent()], false, null), false)
  assert.equal(noAgentToRun([agent({ starting: true })], false, null), false)
  // Not known yet, or not knowable: the composer stays as it is.
  assert.equal(noAgentToRun([], true, null), false)
  assert.equal(noAgentToRun([], false, 'offline'), false)
})

test('an agent gone from someone’s computer says the computer may no longer be shared', () => {
  const gone: RuntimeControl = {
    value: { id: 'local_maya_mac-1', provider: 'claude-code', label: 'Claude Code in Maya’s Mac' },
    options: [],
    unavailable: true,
  }

  assert.equal(
    runtimeControlSendBlock(gone),
    'Claude Code in Maya’s Mac is no longer available. It was removed, or its computer is no longer shared with you.',
  )
})

test("a conversation whose agent is gone can't send, and says why", () => {
  const gone: RuntimeControl = {
    value: { id: 'rt-removed', provider: 'claude-code', label: 'Build agent' },
    options: [],
    unavailable: true,
  }

  assert.equal(runtimeGone(gone), true)
  // Moving it is the fix, so its manager is asked to pick; anyone else is told what happened.
  assert.equal(runtimeControlSendBlock({ ...gone, onSelect: noop }), 'Choose a runtime to send')
  assert.equal(runtimeControlSendBlock(gone), 'Build agent is no longer available.')
  // Not known yet, or no agent named at all: nothing to say.
  assert.equal(runtimeGone({ ...gone, unavailable: false }), false)
  assert.equal(
    runtimeGone({ ...gone, value: { provider: 'claude-code', label: 'Claude Code' } }),
    false,
  )
})

test('a conversation on an offline computer offers another runtime to whoever may move it', () => {
  const offline = control({ online: false })

  assert.equal(shouldSwitchAgent(offline), true)
  // Someone who cannot move the conversation has nothing to switch to.
  assert.equal(shouldSwitchAgent({ ...offline, onSelect: undefined }), false)
  // Online, or only signed out: its own fix stays.
  assert.equal(shouldSwitchAgent(control({ online: true })), false)
  assert.equal(shouldSwitchAgent(control({ online: true, signedIn: false })), false)
  // A gone agent already offered it.
  assert.equal(
    shouldSwitchAgent({
      value: { id: 'rt-removed', provider: 'claude-code', label: 'Build agent' },
      options: [],
      unavailable: true,
    }),
    true,
  )
})

test('a runtime on a free Box the cleanup deleted is told apart from any other missing one', () => {
  const team = { freeBoxesDeleted: [{ deviceId: 'dev-1', at: '2026-12-01T00:00:00.000Z' }] }

  assert.equal(wasDeletedFreeBox(team, 'local_user-1_dev-1'), true)
  assert.equal(wasDeletedFreeBox(team, 'local_user-1_dev-1_codex'), true)
  assert.equal(wasDeletedFreeBox(team, 'local_user-1_dev-2'), false)
  assert.equal(wasDeletedFreeBox(team, 'local_user-1_dev-10'), false)
  assert.equal(wasDeletedFreeBox(team, 'cloud_runtime'), false)
  assert.equal(wasDeletedFreeBox({}, 'local_user-1_dev-1'), false)
})

test('a connected Box whose agent is absent is not a paused Box', () => {
  const box = { provider: 'instabox' } as NonNullable<RuntimeInstance['local']>['box']

  assert.equal(pausedBoxLabel(control({ online: false, box }).options?.[0]?.local), 'Box 1')
  assert.equal(
    pausedBoxLabel(control({ online: false, box, probeError: 'Stopped.' }).options?.[0]?.local),
    null,
  )
})
