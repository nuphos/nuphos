import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { Tab } from './model.ts'

let cleanup: (() => void) | undefined
let conversation: Record<string, unknown> = {}

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    setInterval: () => 0,
    clearInterval: () => {},
    api: { agentStart: () => Promise.resolve() },
  }),
})
// Mock React's scheduling and the API only; run the real poll.
mock.module('react', {
  namedExports: {
    useEffect: (effect: () => (() => void) | undefined) => {
      cleanup = effect()
    },
    useRef: <T>(current: T) => ({ current }),
    useSyncExternalStore: () => undefined,
  },
})
mock.module('../../../api.ts', {
  namedExports: { api: { agentGetConversation: () => Promise.resolve(conversation) } },
})
mock.module('../../../architecture/activeDiagram.ts', {
  namedExports: { getActiveDiagramId: () => null },
})
mock.module('../../../lib/analytics.ts', { namedExports: { trackError: () => {} } })
mock.module('./listedRuntimeState.ts', { namedExports: { listsRuntimeState: () => false } })
mock.module('./taskTranscript.ts', { namedExports: { CONVERSATION_TAIL_LIMIT: 50 } })
mock.module('./persistence.ts', {
  namedExports: { fromPersistedMessages: (m: unknown) => m, transcriptSignature: () => '' },
})
mock.module('./toUiMessages.ts', { namedExports: { toUiMessages: () => [] } })
const { useConversationCatchUp } = await import('./useConversationCatchUp.ts')
const { rememberDispatchedDraft, waitingMessages } = await import('./queuedAutoSend.ts')

rememberDispatchedDraft('refused', { id: 'mine', text: 'Check the logs', filePaths: [] })

const message = (id: string, role = 'user') => ({ id, role, parts: [] })

/** What the tab shows after one catch-up read answers with `server`. */
async function catchUp(over: Partial<Tab>, server: Record<string, unknown>): Promise<Tab> {
  const ref = {
    current: [
      {
        id: 'tab-1',
        sessionId: 's1',
        claudeCodeRuntimeAttached: true,
        messages: [message('earlier'), message('mine')],
        streaming: false,
        connected: false,
        streamId: null,
        error: null,
        ...over,
      } as unknown as Tab,
    ],
  }

  conversation = server
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Test harness runs the hook's effect.
  useConversationCatchUp({
    activeTab: ref.current[0],
    tabsRef: ref,
    setTabs: (next: (prev: Tab[]) => Tab[]) => {
      ref.current = next(ref.current)
    },
    kubeContextRef: { current: null },
    lastSyncedRef: { current: new Map() },
    stoppedRunIdsRef: { current: new Map() },
    urlRef: { current: '' },
    teamId: 't1',
    visible: true,
  } as never)
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  cleanup?.()

  return ref.current[0]!
}

const kept = (tab: Tab) => waitingMessages(tab).map((item) => [item.text, item.failed])
const ids = (tab: Tab) => tab.messages.map((m) => m.id)
const otherTurn = { activeRun: { streamId: 'other' }, messageCount: 1 }
const stored = (...held: string[]) => ({
  activeRun: null,
  messageCount: 2,
  transcriptUpdatedAt: '2026-01-01T00:00:00Z',
  messages: held.map((id) => message(id)),
  messagesFirstIndex: 0,
})

test('a refused message is kept with the reason when the tab attaches to another turn', async () => {
  const tab = await catchUp({ error: 'Message is too large' }, otherTurn)

  assert.equal(tab.streamId, 'other')
  assert.equal(tab.error, null)
  assert.deepEqual(kept(tab), [['Check the logs', 'Message is too large']])
  assert.deepEqual(ids(tab), ['earlier'])
})

test('a message refused for a sign-in is kept when the tab attaches to another turn', async () => {
  const tab = await catchUp(
    { agentSetupRequired: { message: 'Sign the agent in first' } },
    otherTurn,
  )

  assert.deepEqual(kept(tab), [['Check the logs', 'Sign the agent in first']])
  // The card's "Sign in and resend" would now send an earlier message.
  assert.equal(tab.agentSetupRequired, null)
})

test('a refused message is kept when the stored transcript replaces the chat', async () => {
  const tab = await catchUp({ error: 'Message is too large' }, stored('earlier', 'theirs'))

  assert.deepEqual(kept(tab), [['Check the logs', 'Message is too large']])
  assert.deepEqual(ids(tab), ['earlier', 'theirs'])
})

test('a message the server stored is not shown as not sent', async () => {
  const tab = await catchUp({ error: 'Turn failed' }, stored('earlier', 'mine'))

  assert.deepEqual(kept(tab), [])
  assert.deepEqual(ids(tab), ['earlier', 'mine'])
})

test('a message that ran, was stopped, or is still being sent stays in the chat', async () => {
  for (const over of [
    { error: 'Connection lost', connected: true },
    { error: null },
    { streaming: true, streamId: 'refused' },
    { error: 'Turn failed', messages: [message('mine'), message('reply', 'assistant')] },
    { error: 'Turn failed', messages: [message('from another device')] },
  ] as unknown as Partial<Tab>[]) {
    const tab = await catchUp(over, otherTurn)

    assert.deepEqual(kept(tab), [])
    assert.deepEqual(ids(tab), over.messages?.map((m) => m.id) ?? ['earlier', 'mine'])
  }
})
