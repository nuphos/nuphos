import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { CallTarget } from './CallButton'
import type { CallBot, CallSnapshot } from '../../lib/live-voice/callStore'
import type { VoiceUsage } from '../../types/voice-call'

let current: CallSnapshot | null = null
const started: { teamId: string; sessionId: string; name: string; bot?: CallBot }[] = []

mock.module('../../lib/live-voice/callStore', () => ({
  useLiveCall: () => current,
  callIsOpen: (call: CallSnapshot | null) => Boolean(call && !call.end),
  startCall: (args: (typeof started)[number]) => {
    started.push(args)

    return Promise.resolve()
  },
}))
mock.module('../../hooks/useTeamRole', () => ({ useTeamRole: () => 'MEMBER' }))
mock.module('../../app/workspace/openInApp', () => ({ openInApp: () => {} }))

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

const { CallButton } = await import('./CallButton')
const { createRoot } = await import('react-dom/client')
const { queryKeys } = await import('../../lib/query/keys')

const USAGE: VoiceUsage = {
  available: true,
  subscribed: true,
  usedSeconds: 0,
  limitSeconds: null,
  resetsAt: '2027-01-01T00:00:00.000Z',
  billingUrl: null,
}

async function render(target: CallTarget, empty = true) {
  current = null
  started.length = 0
  const client = new QueryClient()

  client.setQueryData(queryKeys.voiceUsage(target.teamId), USAGE)
  client.setQueryData(queryKeys.agentSessions(target.teamId), [])
  const editorEl = dom.document.createElement('div') as unknown as HTMLDivElement
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(CallButton, {
          target,
          editor: { current: editorEl },
          empty,
          hero: false,
          send: createElement('button', { type: 'button' }, 'Send'),
        }),
      ),
    ),
  )

  return {
    container,
    editorEl,
    button: container.querySelector('button') as unknown as HTMLButtonElement | null,
    wrapper: container.querySelector('span[title]') as unknown as HTMLSpanElement | null,
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
}

test('starts a 1:1 Bot call with Bot metadata when empty, and restores Send when typing', async () => {
  const bot: CallBot = {
    botId: 'bot-1',
    questionsSessionId: 'bot-1',
    face: { id: 'bot-1', name: 'Ops helper', agent: { avatar: '03', provider: 'claude' } },
  }
  const view = await render({ teamId: 'team-1', sessionId: 'chat-1', name: 'Ops helper', bot })

  assert.equal(view.button?.disabled, false)
  await act(() => view.button?.click())
  assert.deepEqual(started, [{ teamId: 'team-1', sessionId: 'chat-1', name: 'Ops helper', bot }])
  view.unmount()

  const typing = await render(
    { teamId: 'team-1', sessionId: 'chat-1', name: 'Ops helper', bot },
    false,
  )

  assert.equal(typing.button?.textContent, 'Send')
  typing.unmount()
})

test('disables the Call button and shortcut when the Bot is offline', async () => {
  const view = await render({
    teamId: 'team-1',
    sessionId: 'chat-1',
    name: 'Ops helper',
    bot: { botId: 'bot-1' },
    disabledReason: 'Ops helper is offline',
  })

  assert.equal(view.button?.disabled, true)
  assert.equal(view.wrapper?.getAttribute('title'), 'Ops helper is offline')
  await act(() => view.button?.click())
  await act(() =>
    view.editorEl.dispatchEvent(
      new dom.KeyboardEvent('keydown', {
        code: 'KeyL',
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
      }) as unknown as Event,
    ),
  )
  assert.deepEqual(started, [])
  view.unmount()
})
