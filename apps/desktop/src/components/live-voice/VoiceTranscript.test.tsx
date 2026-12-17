import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentPersistedMessage } from '../../api'
import type { CallSnapshot } from '../../lib/live-voice/callStore'

let currentCall: CallSnapshot | null = null

function setCall(next: CallSnapshot | null) {
  currentCall = next
}

mock.module('../../lib/live-voice/callStore', () => ({
  useLiveCall: () => currentCall,
  callIsOpen: (call: CallSnapshot | null) => Boolean(call && call.phase !== 'ended'),
  captureCallBaseline: (sessionId: string, ids: readonly string[]) => {
    if (!currentCall || currentCall.phase === 'ended' || currentCall.sessionId !== sessionId) return
    if (currentCall.baselineMessageIds !== undefined) return
    setCall({ ...currentCall, baselineMessageIds: new Set(ids) })
  },
}))

mock.module('../agent/AgentAvatar', () => ({
  AgentAvatar: () => null,
}))

mock.module('../agent/panel/copyTransferImage', () => ({
  copyTransferImage: () => Promise.resolve(),
}))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { ChannelMessages } = await import('../channels/ChannelMessages')
const { useLiveVoiceTranscript } = await import('./useLiveVoiceTranscript')
const { createRoot } = await import('react-dom/client')

const makePost = (id: string, text: string, minute: number, isBot = false) =>
  ({
    id,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString(),
    metadata: {
      version: 1,
      sender: isBot
        ? { type: 'agent', id: 'bot-1', displayName: 'Trip planner' }
        : { type: 'user', id: 'u1', displayName: 'Alex' },
      source: isBot ? 'agent.thread' : 'nuphos',
      sentAt: new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString(),
    },
  }) as unknown as AgentPersistedMessage

const noop = () => {
  /* unused in test */
}

function Harness({
  channelId,
  messages,
  questionRowText,
}: {
  channelId: string
  messages: AgentPersistedMessage[]
  questionRowText?: string
}) {
  const { callActive, visible, deferredCount } = useLiveVoiceTranscript(channelId, messages, true)

  return createElement(ChannelMessages, {
    messages: visible,
    events: [],
    agents: [],
    viewerId: 'u1',
    teamId: 'team-1',
    channelId,
    onOpenBot: noop,
    hideTyping: callActive,
    voiceTranscriptHeld: deferredCount > 0,
    extraRows: questionRowText
      ? [
          {
            at: Date.UTC(2026, 11, 17, 10, 3),
            key: 'q-1',
            node: createElement('div', { 'data-question-card': 'q-1' }, questionRowText),
          },
        ]
      : [],
  })
}

const openCall = (sessionId: string): CallSnapshot => ({
  teamId: 'team-1',
  sessionId,
  name: 'Trip planner',
  phase: 'live',
  liveAt: Date.now(),
  muted: false,
  speaking: true,
  levels: [],
  requests: [],
  remaining: null,
})

test('defers call-period messages during a live voice call and expands them when the call ends', async () => {
  const history = [makePost('h1', 'Earlier hiking plan', 0, false)]
  const during = [
    ...history,
    makePost('v1', 'What is the weather for Saturday?', 1, false),
    makePost('v2', 'Saturday looks sunny with a high of 22C and light wind.', 2, true),
  ]

  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const draw = (messages: AgentPersistedMessage[], questionRowText?: string) =>
    act(() =>
      root.render(createElement(Harness, { channelId: 'chat-1', messages, questionRowText })),
    )

  // Before speaking: call opens with pre-call history; no held notice yet.
  setCall(openCall('chat-1'))
  await draw(history)
  // Effect captures baseline; re-render reflects the locked baseline.
  await draw(history)
  assert.match(container.textContent ?? '', /Earlier hiking plan/)
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)

  // During the call: new spoken messages stay hidden, notice appears, open question stays visible.
  await draw(during, 'Should I book the trail shuttle?')
  assert.match(container.textContent ?? '', /Earlier hiking plan/)
  assert.doesNotMatch(container.textContent ?? '', /What is the weather for Saturday/)
  assert.doesNotMatch(container.textContent ?? '', /Saturday looks sunny/)
  assert.ok(container.querySelector('[data-live-voice-transcript-held]'))
  assert.match(container.textContent ?? '', /Voice call transcript will appear when the call ends/)
  assert.match(container.textContent ?? '', /Should I book the trail shuttle/)

  // Call ends: notice disappears and the full spoken conversation expands immediately.
  if (currentCall)
    setCall({ ...currentCall, phase: 'ended', end: { reason: 'hangup', at: Date.now() } })
  await draw(during)
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)
  assert.match(container.textContent ?? '', /Earlier hiking plan/)
  assert.match(container.textContent ?? '', /What is the weather for Saturday/)
  assert.match(container.textContent ?? '', /Saturday looks sunny/)

  await act(() => root.unmount())
  container.remove()
  setCall(null)
})
