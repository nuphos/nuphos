import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentPersistedMessage } from '../../api'

const rendered = (toolCallId: string, artifactId: string) => ({
  type: 'tool-render_artifact',
  toolCallId,
  state: 'output-available',
  input: { artifactId, title: artifactId, kind: 'markdown', content: '# Report' },
})
const message = (id: string, role: string, parts: unknown[]) =>
  ({ id, role, parts, createdAt: '2026-11-17T09:00:00Z' }) as unknown as AgentPersistedMessage

const dom = new Window()

Object.assign(globalThis, {
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const actual = await import('../../api')

mock.module('../../api', () => ({
  ...actual,
  api: {
    agentGetConversation: async () => ({
      messages: [
        message('turn', 'assistant', [rendered('sent', 'report'), rendered('unsent', 'draft')]),
      ],
    }),
  },
}))
const sessions = await import('../sidebar/agentSessions')

mock.module('../sidebar/agentSessions', () => ({
  ...sessions,
  useAgentSessions: () => ({ data: [] }),
}))

test('a Bot’s chat shows an artifact it posted under the post only (#9029)', async () => {
  const { useBotChatCards } = await import('./useBotChatCards')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const posts = [message('post', 'user', [rendered('sent', 'report')])]
  let cards: string[] = []
  const Chat = () => {
    cards = useBotChatCards('team', 'chat', 'bot', undefined, posts).map((row) => row.key)

    return null
  }

  await act(async () => root.render(createElement(Chat)))
  assert.deepEqual(cards, ['card-unsent'])
  await act(async () => root.unmount())
})
