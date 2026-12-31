import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const entry = {
  deviceId: 'mac',
  actorUserId: 'bryan',
  conversationOwnerUserId: 'bryan',
  origin: 'user',
  teamId: 'team',
  sessionId: 'chat',
  commandRedacted: false,
  requestedAt: '2026-11-16T00:00:00Z',
  dispatchedAt: null,
  finishedAt: null,
  durationMs: 8,
  outcome: 'ok',
  exitCode: 0,
  reason: null,
}

test('a call without a command draws no command line, and an untitled task has a name', async () => {
  const dom = new Window()

  Object.assign(dom, {
    api: {
      deviceListAudit: async () => ({
        entries: [
          { ...entry, id: 'a', conversationTitle: 'Release', command: 'git status' },
          { ...entry, id: 'b', conversationTitle: '', command: '' },
        ],
        nextCursor: null,
      }),
    },
  })
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const { DeviceActivityList } = await import('./DeviceActivityList')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(DeviceActivityList),
      ),
    ),
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

  try {
    const lines = [...container.querySelectorAll('.font-mono')].map((line) => line.textContent)

    assert.deepEqual(lines, ['git status'])
    assert.match(container.textContent ?? '', /You·Release/)
    assert.match(container.textContent ?? '', /You·Untitled task/)
  } finally {
    await act(() => root.unmount())
  }
})
