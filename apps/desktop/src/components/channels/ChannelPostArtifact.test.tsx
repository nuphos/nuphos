import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import type { AgentPersistedMessage } from '../../api'

mock.module('../agent/AgentAvatar', () => ({ AgentAvatar: () => null }))

const window = new Window()

Object.assign(globalThis, {
  window,
  document: window.document,
  location: window.location,
  navigator: window.navigator,
  localStorage: window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { ChannelMessage } = await import('./ChannelPost')

const post = {
  id: 'm1',
  role: 'user',
  parts: [
    { type: 'text', text: 'The report is ready.' },
    {
      type: 'tool-render_artifact',
      toolCallId: 'call-1',
      state: 'output-available',
      input: {
        artifactId: 'report',
        title: 'Latency report',
        kind: 'markdown',
        content: '# Latency',
      },
    },
  ],
  createdAt: '2026-11-17T09:00:00Z',
  metadata: {
    version: 1,
    sender: { type: 'agent', id: 'bot-1', displayName: 'Scribe' },
    source: 'agent.thread',
    sourceSessionId: 'bot-1',
    sentAt: '2026-11-17T09:00:00Z',
  },
} as unknown as AgentPersistedMessage

test('a post draws the artifact it carries as a card (#9029)', async () => {
  const host = window.document.createElement('div')
  const root = createRoot(host as unknown as Element)

  await act(async () => {
    root.render(
      <ChannelMessage
        message={post}
        at={0}
        first
        fresh={false}
        viewerId="viewer"
        teamId="t"
        links={{ channelId: 'c', renderLink: (_, children) => children }}
        onOpenBot={() => {}}
      />,
    )
  })

  assert.match(host.textContent, /Latency report/)
  await act(async () => root.unmount())
})
