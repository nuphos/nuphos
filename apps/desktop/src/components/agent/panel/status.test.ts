import assert from 'node:assert/strict'
import test from 'node:test'

import { syncQueued } from './queuedAutoSend.ts'
import { computeStatus } from './status.ts'

import type { Message, Tab } from './model.ts'

const message = {
  role: 'assistant',
  parts: [{ type: 'tool', state: 'input-available' }],
} as Message

function tab(label: string, state: 'idle' | 'active' = 'active'): Tab {
  return {
    sessionId: 's',
    claudeCodeRuntimeAttached: true,
    messages: [message],
    streaming: true,
    phase: 'thinking',
    runtimeState: { schemaVersion: 2, state, label },
  } as Tab
}
test('runtime labels override stale local streaming, phase and unfinished cards', () => {
  for (const label of ['Waiting for approval', 'Finishing the request…', 'Agent: rate_limited']) {
    assert.deepEqual(computeStatus(tab(label), message), { label })
  }
})
test('an unreachable or outdated runtime adds no line; the agent dot says it', () => {
  const current = tab('unused')

  for (const runtimeState of [
    { state: 'disconnected' as const },
    { state: 'unsupported' as const },
    { state: 'active' as const, label: 'Thinking…' },
  ]) {
    current.runtimeState = runtimeState
    assert.equal(computeStatus(current, message), null)
  }
})

test('optimistic first message does not imply a lost runtime connection', () => {
  const current = tab('unused')

  current.claudeCodeRuntimeAttached = false
  current.runtimeState = undefined
  assert.equal(computeStatus(current, message)?.label, 'Connecting…')
})

test('a fork waiting for its first message is not connecting; sending it is', () => {
  // As forkConversation builds it: the source's history, no stored session yet.
  const fork = {
    sessionId: 'fork',
    unsaved: true,
    connected: true,
    streaming: false,
    messages: [{ role: 'user', parts: [] }, message],
  } as unknown as Tab

  assert.equal(computeStatus(fork, message), null)
  assert.equal(computeStatus({ ...fork, streaming: true }, message)?.label, 'Connecting…')
})

test('an opened conversation awaiting its first runtime read shows no status', () => {
  const current = tab('unused')

  current.runtimeState = undefined
  assert.equal(computeStatus(current, message), null)
})

test('idle and dormant runtimes do not add readiness text to the conversation', () => {
  for (const state of ['idle', 'dormant'] as const) {
    const current = tab(state === 'idle' ? 'Ready' : 'Ready to start')

    current.runtimeState = { ...current.runtimeState!, state, phase: state }
    assert.equal(computeStatus(current, message), null)
  }
})
test('a stopped turn leaves no status line under the transcript', () => {
  const current = tab('Stopped', 'idle')

  current.runtimeState!.phase = 'cancelled'
  assert.equal(computeStatus(current, message), null)
})
test('background work stays visible even when the provider is idle', () => {
  const current = tab('Background tools running', 'idle')

  current.runtimeState!.phase = 'background_tools'
  assert.equal(computeStatus(current, message)?.label, 'Background tools running')
})
test('running shells are left to the composer chip instead of a transcript line', () => {
  const current = tab('Background tools are still running', 'idle')

  current.runtimeState!.phase = 'background_tools'
  current.runtimeState!.tools = [
    { id: 't1', terminal: { terminalId: 't1', command: 'sleep 30', status: 'running' } },
  ]
  assert.equal(computeStatus(current, message), null)
})
test('a failed turn that explains itself does not also claim the session was interrupted', () => {
  const failed = {
    role: 'assistant',
    parts: [
      { type: 'text', text: '我查一下目前' },
      { type: 'turn-interrupted', id: 'i', reason: 'error', message: 'blocked', createdAt: '' },
    ],
  } as Message

  // An interrupted session and a failed request both end the turn with that notice.
  for (const [phase, label] of [
    ['interrupted', 'Session interrupted'],
    ['failed', 'Request failed'],
  ]) {
    const current = tab(label, 'idle')

    current.runtimeState = {
      ...current.runtimeState!,
      state: phase === 'failed' ? 'idle' : 'interrupted',
      phase,
      actions: { send: true, cancel: false, steer: false },
    }
    current.messages = [failed]
    assert.equal(computeStatus(current, failed), null, phase)
    assert.equal(computeStatus(current, message)?.label, label)

    current.runtimeState.actions = { send: false, cancel: false, steer: false }
    assert.equal(computeStatus(current, failed)?.label, label)
  }
})
// #4816: the usage limit refused a queued message; the queue strip says why and that it waits.
test('a refused turn the usage limit holds is left to the queue strip', () => {
  const current = tab('Request failed', 'idle')

  current.runtimeState = {
    ...current.runtimeState!,
    phase: 'failed',
    actions: { send: true, cancel: false, steer: false },
  }
  assert.equal(computeStatus({ ...current, queueHeld: {} }, message), null)
})
// #5430: the refused message was taken back, so its refusal is about nothing left.
const refused = {
  schemaVersion: 2,
  state: 'idle' as const,
  phase: 'failed',
  label: 'Request failed',
  lastOutcome: { result: null, error: { message: 'Out of usage' } },
  actions: { send: true, cancel: false, steer: false },
  epoch: 'e',
  revision: 1,
}

function takenBack(): Tab {
  const held = syncQueued(tab('unused'), [], {}, refused)

  return { ...syncQueued(held, [], undefined, refused), runtimeState: refused }
}
test('a refusal whose held message was taken back shows no failed request', () => {
  assert.equal(computeStatus(takenBack(), message), null)
})
// The server tries a held message again; a try can be running when it is taken back, and its
// refusal lands after the take-back.
test('a refusal from a try running when its held message was taken back shows no failed request', () => {
  const trying = { ...refused, state: 'active' as const, phase: 'running', lastOutcome: null }
  const held = syncQueued(tab('unused'), [], {}, refused)
  const during = syncQueued(held, [], undefined, trying)

  assert.equal(computeStatus({ ...during, runtimeState: refused }, message), null)
})
// The queue can say held before this tab hears of the refusal that held it, which then lands
// after the take-back. A snapshot can move its revision before then without a new outcome.
test('a refusal this tab hears of only after its held message was taken back shows no failed request', () => {
  const ahead = { ...refused, phase: 'completed', lastOutcome: { result: 'ok', error: null } }
  const held = syncQueued(tab('unused'), [], {}, ahead)
  const after = syncQueued(syncQueued(held, [], undefined, ahead), [], undefined, {
    ...ahead,
    revision: 2,
  })
  const late = { ...refused, revision: 3 }

  assert.equal(computeStatus({ ...after, runtimeState: late }, message), null)
  assert.equal(
    computeStatus({ ...syncQueued(after, [], undefined, late), runtimeState: late }, message),
    null,
  )
})
test('a turn that ends well after the take-back leaves the next failure to show', () => {
  const ahead = { ...refused, phase: 'completed', lastOutcome: { result: 'ok', error: null } }
  const held = syncQueued(tab('unused'), [], {}, ahead)
  const later = syncQueued(syncQueued(held, [], undefined, ahead), [], undefined, {
    ...ahead,
    lastOutcome: { result: 'later', error: null },
    revision: 3,
  })
  const boom = { ...refused, revision: 4, lastOutcome: { result: null, error: { message: '500' } } }

  assert.equal(computeStatus({ ...later, runtimeState: boom }, message)?.label, 'Request failed')
})
test('a failed request nothing explains still shows, as a failure in the background does', () => {
  assert.equal(
    computeStatus({ ...tab('unused'), runtimeState: refused }, message)?.label,
    'Request failed',
  )
})
test('the next failed request shows even after an earlier one was taken back', () => {
  const next = { ...refused, lastOutcome: { result: null, error: { message: 'boom' } } }

  assert.equal(
    computeStatus({ ...takenBack(), runtimeState: next }, message)?.label,
    'Request failed',
  )
})
test('a stop asked for here says so before the runtime does, until the turn ends', () => {
  const current = { ...tab('Running a command…'), phase: 'stopping' } as Tab

  assert.equal(computeStatus(current, message)?.label, 'Stopping…')
  assert.equal(
    computeStatus({ ...current, streaming: false }, message)?.label,
    'Running a command…',
  )
  current.runtimeState = { ...current.runtimeState!, state: 'idle', phase: 'cancelled' }
  assert.equal(computeStatus(current, message), null)
})
