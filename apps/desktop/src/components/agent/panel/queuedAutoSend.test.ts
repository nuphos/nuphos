import assert from 'node:assert/strict'
import test from 'node:test'

import {
  adoptSideStream,
  canStopTurn,
  dispatchedDraft,
  forgetTakenBack,
  movedUp,
  rememberDispatchedDraft,
  rememberSideSend,
  rememberTakenBack,
  runtimeMayAcceptLater,
  runtimeSendRefusal,
  sendsAsNewSession,
  showQueued,
  showTurnQueued,
  syncQueued,
  takeSideSend,
  usageHoldNotice,
  waitingMessages,
  withoutQueued,
} from './queuedAutoSend.ts'

import type { Tab } from './model.ts'
import type { RuntimeExecution } from '../../../lib/runtimeExecution.ts'

const tab = (overrides: Partial<Tab> = {}): Tab =>
  ({
    id: 'tab-1',
    sessionId: 'session-1',
    title: 'Chat',
    messages: [],
    streaming: false,
    connected: true,
    streamId: null,
    ...overrides,
  }) as Tab

const status = (send: boolean): RuntimeExecution => ({
  schemaVersion: 2,
  state: 'idle',
  label: send ? 'Ready' : 'Reading session settings',
  actions: { send, cancel: false, steer: false },
  observedAt: performance.now(),
})

test('a turn the server queued leaves the transcript for the strip; the tab follows what runs', () => {
  rememberDispatchedDraft('stream-1', { id: 'msg-1', text: 'and the arrow keys', filePaths: [] })
  const sent = tab({
    streaming: true,
    streamId: 'stream-1',
    messages: [
      { id: 'earlier', role: 'assistant', parts: [] },
      { id: 'msg-1', role: 'user', parts: [{ type: 'text', text: 'and the arrow keys' }] },
    ],
  })
  const queued = showTurnQueued(sent, dispatchedDraft('stream-1'))

  assert.equal(queued.streaming, false)
  assert.equal(queued.streamId, null)
  assert.deepEqual(
    queued.messages.map((message) => message.id),
    ['earlier'],
  )
  assert.deepEqual(waitingMessages(queued), [
    { id: 'msg-1', text: 'and the arrow keys', filePaths: [] },
  ])
  // Its turn starting puts it in the transcript, and the strip lets it go.
  const started = {
    ...queued,
    messages: [...queued.messages, { id: 'msg-1', role: 'user' as const, parts: [] }],
  }

  assert.deepEqual(waitingMessages(started), [])
})

test('a send from a tab showing another turn waits without taking that turn', () => {
  const busy = tab({ streaming: true, streamId: 'thread-turn' })

  rememberSideSend('side-1', busy.id)
  rememberDispatchedDraft('side-1', { id: 'msg-2', text: 'next', filePaths: [] })
  const waiting = showQueued(busy, { id: 'msg-2', text: 'next', filePaths: [] })

  assert.equal(waiting.streamId, 'thread-turn')
  assert.deepEqual(
    waitingMessages(waiting).map((item) => item.id),
    ['msg-2'],
  )
  // The first event names the tab once; a turn that started at once is adopted.
  assert.equal(takeSideSend('side-1'), busy.id)
  assert.equal(takeSideSend('side-1'), undefined)
  const adopted = adoptSideStream(waiting, 'side-1', dispatchedDraft('side-1')?.id)

  assert.equal(adopted.streamId, 'side-1')
  assert.equal(adopted.streaming, true)
  assert.deepEqual(waitingMessages(adopted), [])
})

test('a refusal with nothing to show only clears the transport', () => {
  const cleared = showTurnQueued(tab({ streaming: true, streamId: 's' }), undefined)

  assert.equal(cleared.streaming, false)
  assert.equal(cleared.queued, undefined)
})

test('only an agent that can never accept a message is not waited on', () => {
  assert.equal(runtimeMayAcceptLater(status(false)), true)
  assert.equal(runtimeMayAcceptLater(undefined), true)
  assert.equal(
    runtimeMayAcceptLater({ state: 'disconnected', observedAt: performance.now() }),
    true,
  )
  assert.equal(runtimeMayAcceptLater({ state: 'idle', observedAt: performance.now() }), false)
})

test("a fork's first send goes straight out; a second one while it runs queues", () => {
  assert.equal(sendsAsNewSession({ unsaved: true, streaming: false }), true)
  assert.equal(sendsAsNewSession({ unsaved: true, streaming: true }), false)
  assert.equal(sendsAsNewSession({ unsaved: false, streaming: false }), false)
})

test('the strip follows the server queue but keeps what is still being sent', () => {
  rememberSideSend('side-sync', 'tab-1')
  rememberDispatchedDraft('side-sync', { id: 'sending', text: 'on its way', filePaths: [] })
  const local = tab({
    queued: [
      { id: 'dropped', text: 'the server dropped this', filePaths: [] },
      { id: 'kept', text: 'still waits', filePaths: ['a.png'] },
      { id: 'sending', text: 'on its way', filePaths: [] },
    ],
  })
  const synced = syncQueued(local, [
    { id: 'theirs', mine: false, text: "a teammate's" },
    { id: 'kept', mine: true, text: 'still waits' },
    { id: 'after-restart', mine: true, text: 'sent before a restart' },
  ])

  assert.deepEqual(
    synced.queued?.map((item) => item.id),
    ['kept', 'after-restart', 'sending'],
  )
  // The local copy keeps its attachments.
  assert.deepEqual(synced.queued?.[0]?.filePaths, ['a.png'])
  takeSideSend('side-sync')
})

// #5430: a queued message the runtime refused was left in the thread as sent, then
// "Request failed". The server keeps it out of the transcript while it waits.
test('a message the server still lists as waiting is not in the transcript', () => {
  const thread = [
    { id: 'earlier', role: 'assistant' as const, parts: [] },
    { id: 'refused', role: 'user' as const, parts: [{ type: 'text' as const, text: 'compact' }] },
  ]
  const listed = [{ id: 'refused', mine: true, text: 'compact' }]
  const held = syncQueued(tab({ messages: thread }), listed, {})

  assert.deepEqual(
    held.messages.map((message) => message.id),
    ['earlier'],
  )
  assert.deepEqual(
    waitingMessages(held).map((item) => item.id),
    ['refused'],
  )
  // Nothing to drop keeps the transcript as it is, so the sync does not run again.
  assert.equal(syncQueued(held, listed, {}).messages, held.messages)
  // A turn that took it keeps it listed until the agent answers, before this tab
  // sees the turn as running; its bubble stays.
  assert.deepEqual(
    syncQueued(tab({ messages: thread }), listed).messages.map((message) => message.id),
    ['earlier', 'refused'],
  )
  // Behind the head, nothing runs, whatever the tab shows.
  const behind = [{ id: 'ahead', mine: false, text: 'ahead' }, ...listed]

  assert.deepEqual(
    syncQueued(tab({ messages: thread, streaming: true }), behind).messages.map(
      (message) => message.id,
    ),
    ['earlier'],
  )
})

// #4573: a queue held by the usage limit said "Runs after the turn ahead",
// with no turn ahead. The server says why it holds, and the strip says it once.
test('a queue held by the usage limit says so, with the reset when known', () => {
  const held = syncQueued(tab({}), [{ id: 'later', mine: true, text: 'later' }], {
    until: new Date(Date.now() + 90 * 60_000).toISOString(),
  })

  assert.equal(usageHoldNotice(held.queueHeld)?.status, 'pending')
  assert.match(usageHoldNotice(held.queueHeld)?.text ?? '', /usage resets in 1h 30m/)
  assert.equal(usageHoldNotice({})?.text, 'Out of usage. These run when usage resets.')
  // An ordinary queue, or one whose hold has lifted, keeps its own copy.
  assert.equal(usageHoldNotice(syncQueued(held, []).queueHeld), null)
})

// Tim, Desktop on macOS: a runtime connection dropped mid-turn and the composer
// showed only Send, which queued, with no Stop. The runtime reported nothing to
// cancel while a message waited behind a turn the backend still held.
test('the composer offers Stop through a dropped runtime connection and after the reconnect gives up', () => {
  const waiting = [{ id: 'next', text: 'then remove the worktree', filePaths: [] }]
  const running: RuntimeExecution = {
    schemaVersion: 2,
    state: 'active',
    actions: { send: false, cancel: true, steer: false },
  }
  // What the backend answers while it cannot reach the runtime (READY_FOR_NEXT_MESSAGE).
  const unreachable: RuntimeExecution = {
    schemaVersion: 2,
    state: 'dormant',
    phase: 'dormant',
    actions: { send: true, cancel: false, steer: false },
  }

  assert.equal(canStopTurn(tab({ runtimeState: running })), true)
  // Reconnect window: the tab still follows its turn, or a message waits behind it.
  assert.equal(canStopTurn(tab({ runtimeState: unreachable, streaming: true })), true)
  assert.equal(canStopTurn(tab({ runtimeState: { state: 'disconnected' }, streaming: true })), true)
  assert.equal(canStopTurn(tab({ runtimeState: unreachable, queued: waiting })), true)
  // After the give-up: the runtime is idle, the message still waits.
  assert.equal(canStopTurn(tab({ runtimeState: status(true), queued: waiting })), true)
  // Nothing ahead: Send only.
  assert.equal(canStopTurn(tab({ runtimeState: status(true) })), false)
  // A queued message whose turn started is not waiting any more.
  assert.equal(
    canStopTurn(
      tab({
        runtimeState: status(true),
        queued: waiting,
        messages: [
          { id: 'next', role: 'user', content: 'then remove the worktree' },
        ] as Tab['messages'],
      }),
    ),
    false,
  )
})

// #4830: a message the usage limit holds waits for the reset, not behind a turn.
test('a queue held by the usage limit, with nothing running, offers no Stop', () => {
  const waiting = [{ id: 'later', text: 'later', filePaths: [] }]

  assert.equal(
    canStopTurn(tab({ runtimeState: status(true), queued: waiting, queueHeld: {} })),
    false,
  )
  // A turn running ahead of it can still be stopped.
  assert.equal(canStopTurn(tab({ streaming: true, queued: waiting, queueHeld: {} })), true)
})

test('an outdated runtime blocks Send with why; one that can take it later does not', () => {
  const outdated = { state: 'idle' as const, observedAt: performance.now() }

  assert.equal(runtimeSendRefusal(outdated), 'Runtime status unavailable — runtime update required')
  assert.equal(runtimeSendRefusal(status(false)), null)
  assert.equal(runtimeSendRefusal(undefined), null)
  assert.equal(runtimeSendRefusal({ state: 'disconnected', observedAt: performance.now() }), null)
})

test('a queue read already in flight does not bring back a message taken back', () => {
  const listed = [
    { id: 'held', mine: true, text: 'held by the usage limit' },
    { id: 'next', mine: true, text: 'then this' },
  ]
  const waiting = tab({
    queued: [
      { id: 'held', text: 'held', filePaths: [] },
      { id: 'next', text: 'then this', filePaths: [] },
    ],
  })

  rememberTakenBack('next')
  try {
    // The read was sent before the take-back and still lists it.
    const shown = syncQueued(withoutQueued(waiting, 'next'), listed, {})

    assert.deepEqual(
      shown.queued?.map((item) => item.id),
      ['held'],
    )
    // A take-back the server refused leaves it waiting, and the strip shows it again.
    forgetTakenBack('next')
    assert.deepEqual(
      syncQueued(shown, listed, {}).queued?.map((item) => item.id),
      ['held', 'next'],
    )
  } finally {
    forgetTakenBack('next')
  }
})

test('a message moved up swaps places with the one ahead; the first stays first', () => {
  const queued = ['a', 'b', 'c'].map((id) => ({ id, text: id, filePaths: [] }))
  const ids = (t: Tab) => t.queued?.map((item) => item.id)

  assert.deepEqual(ids(movedUp(tab({ queued }), 'c')), ['a', 'c', 'b'])
  assert.deepEqual(ids(movedUp(tab({ queued }), 'a')), ['a', 'b', 'c'])
  assert.deepEqual(ids(movedUp(tab({ queued }), 'gone')), ['a', 'b', 'c'])
})

test('a later read replaces a queued message that could not be opened', () => {
  const failed = syncQueued(tab(), [{ id: 'q', mine: true, text: 'why', unreadable: true }])

  assert.equal(failed.queued?.[0]?.unreadable, true)

  const read = syncQueued(failed, [{ id: 'q', mine: true, text: 'run the report' }])

  assert.equal(read.queued?.[0]?.text, 'run the report')
  assert.equal(read.queued?.[0]?.unreadable, undefined)
})
