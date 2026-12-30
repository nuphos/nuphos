import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'

const react = await import('react')
const apiModule = await import('../../../api')
const reactQuery = await import('@tanstack/react-query')
let listCalls = 0
const pagesBefore: number[] = []
const cleanups: (() => void)[] = []

mock.module('react', () => ({
  ...react,
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => undefined | (() => void)) => {
    const cleanup = fn()

    if (cleanup) cleanups.push(cleanup)
  },
  useMemo: (fn: () => unknown) => fn(),
  useRef: (value: unknown) => ({ current: value }),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, () => undefined],
}))
mock.module('../../../api', () => ({
  ...apiModule,
  api: {
    agentListPlans: async () => {
      listCalls++

      return { plans: [] }
    },
    // Pages of 30, from a transcript of 90 whose last 30 are loaded.
    agentGetConversationMessages: async (_id: string, { before }: { before: number }) => {
      pagesBefore.push(before)
      const firstIndex = Math.max(0, before - 30)

      return {
        firstIndex,
        messages: Array.from({ length: before - firstIndex }, (_, i) => ({
          id: `m${String(firstIndex + i)}`,
          role: 'user',
          parts: [{ type: 'text', text: 'Hi' }],
        })),
      }
    },
  },
}))
// The sidebar's listing, as the query cache holds it.
let listed: { sessionId: string; title: string }[] = []

mock.module('@tanstack/react-query', () => ({
  ...reactQuery,
  useQuery: ({ select }: { select: (rows: typeof listed) => unknown }) => ({
    data: select(listed),
  }),
}))
const { usePanelPlanPane } = await import('./usePanelPlanPane')

test('a streaming conversation without a Plan does not list Plans', async () => {
  listCalls = 0
  usePanelPlanPane({
    activeId: 'tab',
    activeTab: { sessionId: 'session', streaming: true, messages: [] },
    teamId: 'team',
    panelRootRef: { current: null },
    credentialAccessRef: { current: new Map() },
    lastCredentialSyncedRef: { current: new Map() },
    visible: false,
    variant: 'page',
  } as never)
  await new Promise((resolve) => setImmediate(resolve))
  for (const cleanup of cleanups.splice(0)) cleanup()
  assert.equal(listCalls, 0)
})

test('the titlebar is told the name the sidebar lists the Task by', () => {
  const reported: string[] = []
  const acc = {
    activeId: 'tab',
    activeTab: { sessionId: 'session', title: 'Check why the weekly sales repor…', messages: [] },
    teamId: 'team',
    panelRootRef: { current: null },
    credentialAccessRef: { current: new Map() },
    lastCredentialSyncedRef: { current: new Map() },
    visible: false,
    variant: 'page',
    onTitleChange: (title: string) => reported.push(title),
  } as never

  // Not listed yet: the panel's own name for it.
  listed = []
  usePanelPlanPane(acc)
  // Its agent renamed it, which only the listing hears of.
  listed = [{ sessionId: 'session', title: 'Audit weekly report totals' }]
  usePanelPlanPane(acc)
  for (const cleanup of cleanups.splice(0)) cleanup()
  assert.deepEqual(reported, ['Check why the weekly sales repor…', 'Audit weekly report totals'])
})

async function locate(messageId: string) {
  let tick = () => {}
  const located = { consumed: 0 }
  const tabsRef = {
    current: [
      {
        id: 'tab',
        sessionId: 'session',
        historyBaseIndex: 60,
        messages: Array.from({ length: 30 }, (_, i) => ({ id: `m${String(60 + i)}` })),
      },
    ],
  }
  const timers = {
    setInterval: (fn: () => void) => {
      tick = fn

      return 1
    },
    clearInterval: () => {},
  }
  const renderPane = usePanelPlanPane

  Object.defineProperty(globalThis, 'window', { configurable: true, value: timers })
  listed = []
  renderPane({
    activeId: 'tab',
    activeTab: { sessionId: 'session', messages: [] },
    teamId: 'team',
    // Nothing is drawn here, so what is loaded is all there is to see.
    panelRootRef: { current: null },
    credentialAccessRef: { current: new Map() },
    lastCredentialSyncedRef: { current: new Map() },
    visible: false,
    variant: 'page',
    pendingLocate: { sessionId: 'session', target: { messageId } },
    onLocateConsumed: () => {
      located.consumed += 1
    },
    tabsRef,
    setTabs: (change: (tabs: typeof tabsRef.current) => typeof tabsRef.current) => {
      tabsRef.current = change(tabsRef.current)
    },
  } as never)
  for (let i = 0; i < 40 && !located.consumed; i++) {
    tick()
    await new Promise((resolve) => setImmediate(resolve))
  }
  for (const cleanup of cleanups.splice(0)) cleanup()

  return { ...located, pages: pagesBefore.splice(0), first: tabsRef.current[0]?.messages[0]?.id }
}

test('a link to a message before the loaded tail pages back to it, and no further', async () => {
  assert.deepEqual(await locate('m40'), { consumed: 1, pages: [60], first: 'm30' })
  assert.deepEqual(await locate('m70'), { consumed: 1, pages: [], first: 'm60' })
})

test('a link to a message that is nowhere pages to the start, then gives up', async () => {
  assert.deepEqual(await locate('deleted'), { consumed: 1, pages: [60, 30], first: 'm0' })
})
