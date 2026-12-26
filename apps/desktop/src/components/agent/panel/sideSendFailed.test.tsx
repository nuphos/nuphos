import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { followSideSend } from './agentEvents'
import { retractTarget } from './composerRecall'
import {
  failQueued,
  rememberDispatchedDraft,
  rememberSideSend,
  syncQueued,
  waitingMessages,
} from './queuedAutoSend'

import type { Tab } from './model'

const tab = (): Tab =>
  ({
    id: 'tab-1',
    sessionId: 'session-1',
    title: 'Chat',
    messages: [],
    streaming: true,
    connected: true,
    streamId: 'running',
    queued: [{ id: 'q1', text: 'Check the deploy', filePaths: [] }],
  }) as unknown as Tab

function sideSend(ev: Record<string, unknown>): Tab {
  let tabs = [tab()]
  const ctx = {
    streamOwnersRef: { current: new Map() },
    tabsRef: { current: tabs },
    setTabs: (next: Tab[] | ((prev: Tab[]) => Tab[])) => {
      tabs = typeof next === 'function' ? next(tabs) : next
    },
  }

  rememberSideSend('side', 'tab-1')
  rememberDispatchedDraft('side', { id: 'q1', text: 'Check the deploy', filePaths: [] })
  followSideSend(ctx as never, 'side', ev)

  return tabs[0]
}

// #5951: a message the server refused used to vanish from the chat with only a toast.
test('a refused side send stays in the strip with the reason', () => {
  const item = sideSend({ type: 'agent-setup-required', message: 'Sign the agent in first' })
    .queued?.[0]

  assert.equal(item?.text, 'Check the deploy')
  assert.equal(item?.failed, 'Sign the agent in first')
})

// #8240: the tab sent it as its own turn, then attached to another client's turn.
function leftSend(ev: Record<string, unknown>, shownBefore = false): Tab[] {
  const shown = {
    ...tab(),
    messages: [{ id: 'earlier' }, { id: 'mine' }],
    queued: [],
  } as unknown as Tab
  let tabs = [shown, { ...tab(), id: 'tab-2' }]
  const ctx = {
    streamOwnersRef: {
      current: new Map(shownBefore ? [['left', { sessionId: 'session-1' }]] : []),
    },
    tabsRef: { current: tabs },
    setTabs: (next: (prev: Tab[]) => Tab[]) => {
      tabs = next(tabs)
    },
  }

  rememberDispatchedDraft('left', { id: 'mine', text: 'Check the logs', filePaths: [] })
  followSideSend(ctx as never, 'left', ev)

  assert.equal(tabs[0].streamId, 'running')
  assert.deepEqual(tabs[1], { ...tab(), id: 'tab-2' })

  return tabs
}

const messageIds = (t: Tab) => t.messages.map((message) => message.id)

test('a queued message leaves the transcript of a tab that now shows another turn', () => {
  const [shown] = leftSend({ type: 'queued' })

  assert.deepEqual(waitingMessages(shown), [{ id: 'mine', text: 'Check the logs', filePaths: [] }])
  assert.deepEqual(messageIds(shown), ['earlier'])
})

for (const [ev, reason] of [
  [{ type: 'error', error: 'Message is too large' }, 'Message is too large'],
  [{ type: 'agent-setup-required', message: 'Sign the agent in first' }, 'Sign the agent in first'],
  [{ type: 'runtime-not-ready' }, "The runtime isn't ready yet"],
  [{ type: 'aborted' }, 'Your message was not sent'],
] as const) {
  test(`a send refused with ${ev.type} is kept with the reason behind another turn`, () => {
    const [shown] = leftSend(ev)

    assert.deepEqual(
      waitingMessages(shown).map((item) => [item.text, item.failed]),
      [['Check the logs', reason]],
    )
    assert.deepEqual(messageIds(shown), ['earlier'])
  })
}

test('a message whose turn already ran is not marked as not sent', () => {
  const [shown] = leftSend({ type: 'error', error: 'Connection lost' }, true)

  assert.deepEqual(waitingMessages(shown), [])
  assert.deepEqual(messageIds(shown), ['earlier', 'mine'])
})

test('a side send that is not ready still names a reason', () => {
  assert.ok(sideSend({ type: 'runtime-not-ready' }).queued?.[0]?.failed)
})

test('a server sync keeps a message the server never held', () => {
  const failed = failQueued(tab(), 'q1', 'Not sent')
  const synced = syncQueued(failed, [])

  assert.deepEqual(
    waitingMessages(synced).map((item) => item.failed),
    ['Not sent'],
  )
})

test('a message the server later lists is no longer marked not sent', () => {
  const failed = failQueued(tab(), 'q1', 'Network error')
  const synced = syncQueued(failed, [{ id: 'q1', mine: true, text: 'Check the deploy' }])

  assert.equal(waitingMessages(synced)[0]?.failed, undefined)
})

test('Esc does not take back a message the server never held', () => {
  assert.equal(retractTarget(failQueued({ ...tab(), streaming: false }, 'q1', 'Not sent')), null)
})

test('a failed row whose message is already in the transcript is dropped', () => {
  const failed = failQueued(tab(), 'q1', 'Network error')
  const started = { ...failed, messages: [{ id: 'q1' }] } as unknown as Tab

  assert.equal(waitingMessages(syncQueued(started, [])).length, 0)
})
