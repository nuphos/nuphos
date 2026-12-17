import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { publishRuntimeStates } from '../../lib/agentRuntimeStates'

import type { ChannelAgent } from '../../api/agent-types'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

// The Bot's runtime as its details read it; the chat's own list is never needed for a Bot.
mock.module('./useBotRuntimeControl', () => ({
  useBotRuntimeControl: () => ({ teamId: 'team', value: null, options: [] }),
}))
mock.module('../agent/panel/useSessionConfig', () => ({ useSessionConfig: () => ({}) }))

const { useBotComposerControls } = await import('./useBotComposerControls')

/** The composer's control for the Bot's own chat, or a group chat's, as the chat renders it. */
async function composerOf(owned: boolean, group?: ChannelAgent[]) {
  const dom = new Window()
  const values = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  Object.assign(globalThis, values)
  const { createRoot } = await import('react-dom/client')
  let control: RuntimeControl | undefined
  const Chat = () => {
    control = useBotComposerControls(
      [
        'team',
        group ? undefined : 'bot',
        owned,
        { id: 'me' } as never,
        () => {},
        group && { agents: group },
      ],
      () => {},
    ).runtimeControl

    return null
  }
  const root = createRoot(dom.document.createElement('div'))

  try {
    await act(() =>
      root.render(
        createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Chat)),
      ),
    )
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of original)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    await dom.happyDOM.close()
  }

  return control
}

const failedWith = (message: string) =>
  publishRuntimeStates([
    [
      'bot',
      {
        schemaVersion: 2,
        state: 'idle',
        phase: 'failed',
        label: 'Request failed',
        lastOutcome: { result: null, error: { message } },
      },
    ],
  ])

// #7045: the sidebar marked the failure, while the Bot's own chat said nothing.
test("a Bot's own chat says its last reply failed", async () => {
  failedWith('API Error: 400 {"type":"error","error":{"message":"prompt is too long: 210000"}}')
  const notice = (await composerOf(true))?.offlineAgent

  assert.equal(notice?.kind, 'failed')
  assert.equal(notice.text, 'Couldn’t reply: The conversation is too long for the model')
})

// A group chat's member Bots are mostly other people's, which only their owners can bring back:
// its composer says nothing about them, and its members list shows their state.
test("a group chat's composer says nothing about a member Bot that cannot reply", async () => {
  const scribe: ChannelAgent = {
    sessionId: 'scribe',
    title: 'Scribe',
    ownerId: 'someone-else',
    presence: { state: 'offline', reason: 'computer_offline', message: 'Its computer is off.' },
  }

  assert.equal((await composerOf(false, [scribe]))?.offlineAgent, undefined)
})
