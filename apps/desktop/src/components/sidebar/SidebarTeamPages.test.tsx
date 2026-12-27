import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentConversation } from '../../api/agent-types'

const TEAM = 'team'
const botChat = (activitySeq: number, text: string) =>
  ({
    sessionId: 'bot-chat',
    kind: 'channel',
    title: 'Nova',
    watching: true,
    faces: [{ id: 'nova', name: 'Nova', agent: {} }],
    activitySeq,
    readSeq: 1,
    lastActiveAt: new Date(activitySeq * 60_000).toISOString(),
    lastMessage: { text, from: 'Nova' },
  }) as unknown as AgentConversation

test('a Bot’s post in a chat the viewer watches raises a system notification', async () => {
  const dom = new Window()
  const notified: { call: string; title?: string; body?: string; sessionId?: string }[] = []
  let listed = botChat(1, 'Hello')
  const api = new Proxy(
    {},
    {
      get: (_, call: string) => (args: never, options?: { kind?: string; scope?: string }) => {
        if (call.startsWith('agentNotify')) {
          const { title, body, sessionId } = args as Record<string, string>

          notified.push({ call, title, body, sessionId })

          return Promise.resolve()
        }
        if (call === 'agentListConversations')
          return Promise.resolve({
            conversations: options?.kind && options.scope === 'mine' ? [listed] : [],
          })
        if (call.startsWith('on')) return () => {}

        return new Promise(() => {})
      },
    },
  )

  Object.assign(dom, { api })
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    location: dom.location,
    localStorage: dom.localStorage,
    navigator: dom.navigator,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    ResizeObserver: dom.ResizeObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  const { createRoot } = await import('react-dom/client')
  const { SidebarTeamPages } = await import('./SidebarTeamPages')
  const { agentSessionsQuery } = await import('./agentSessions')
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  // What the sidebar's poll does; React Query tells its observers a tick later.
  const list = () =>
    act(async () => {
      await client.fetchQuery({ ...agentSessionsQuery(TEAM), staleTime: 0 })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

  try {
    await act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(SidebarTeamPages, {
            page: 0,
            onPage: () => {},
            sections: [],
            onScroll: () => {},
            openSessionId: null,
            listProps: {
              scope: { kind: 'team', teamId: TEAM },
              active: '',
              teamView: true,
              newChatActive: false,
              archivingIds: new Set<string>(),
              isGroupCollapsed: () => false,
              toggleGroup: () => {},
              favoriteMatch: () => {},
              canFavorite: () => false,
              toggleFavorite: () => {},
              onItemMenu: () => {},
              onSelect: () => {},
            },
          }),
        ),
      ),
    )
    await list()
    assert.deepEqual(notified, [], 'what was already there is not news')
    listed = botChat(2, 'The report is ready')
    await list()
    assert.deepEqual(notified, [
      {
        call: 'agentNotifyBotPost',
        title: 'Nova',
        body: 'The report is ready',
        sessionId: 'bot-chat',
      },
    ])
  } finally {
    await act(() => root.unmount())
    client.clear()
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
