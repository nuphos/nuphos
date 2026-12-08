import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/dashboards/useAskBot.test.tsx

const listed: string[] = []

mock.module('../api', () => ({
  api: {
    agentListConversations: (teamId: string) => {
      listed.push(teamId)

      return Promise.resolve({ conversations: [], nextCursor: null })
    },
  },
}))
mock.module('../components/channels/botChannel', () => ({ openBotChannel: () => null }))
mock.module('../lib/agentAvatarChoices', () => ({
  isBotRow: () => false,
  useAgentAvatarPicks: () => new Map(),
}))

const { useAskBot } = await import('./useAskBot')

async function renderAskBot(teamId: string) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Probe = () => {
    useAskBot(teamId, 'dash-1', () => null)

    return null
  }

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(createElement(QueryClientProvider, { client }, createElement(Probe))))
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

  return async () => {
    await act(() => root.unmount())
    client.clear()
  }
}

test("without a team yet, the panel menu doesn't list Bots", async () => {
  listed.length = 0
  const unmount = await renderAskBot('')

  assert.deepEqual(listed, [])
  await unmount()
})

test("with a team, the panel menu lists that team's Bots", async () => {
  listed.length = 0
  const unmount = await renderAskBot('6b13826cb62692213b44f12f')

  assert.deepEqual([...new Set(listed)], ['6b13826cb62692213b44f12f'])
  await unmount()
})
