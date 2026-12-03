import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ChannelAgent } from '../../api'
import type { RuntimeExecution } from '../../lib/runtimeExecution'

const states = new Map<string, RuntimeExecution>()
const noop = () => {}

// The bubble's shimmering line is the agent panel's, whose module graph reads this
// store as well; the whole of it stands in so the chat view renders on its own.
mock.module('../../lib/agentRuntimeStates', () => ({
  useAgentRuntimeStates: () => states,
  getRuntimeStates: () => states,
  runtimeStateOf: (id: string) => states.get(id),
  publishRuntimeStates: noop,
  subscribeRuntimeStates: () => noop,
}))
mock.module('../agent/AgentAvatar', () => ({ AgentAvatar: () => null }))
const { Typing } = await import('./ChannelTyping')
const agents = [{ sessionId: 'bot', title: 'Atlas' }] as ChannelAgent[]
const render = () => renderToStaticMarkup(createElement(Typing, { agents, channelId: 'chat' }))
const running = (extra: Partial<RuntimeExecution> = {}): RuntimeExecution => ({
  state: 'active',
  channelIds: ['chat'],
  tools: [
    {
      id: 'c',
      status: 'in_progress',
      title: 'mcp__nuphos-tools__channel_post',
      description: 'Checking how the Bot list is filtered',
    },
  ],
  ...extra,
})

test('a chat shows the agent typing only for the turn that answers it', () => {
  // A turn a Trigger or another channel woke says nothing here, not even that it runs.
  states.set('bot', { state: 'active', phase: 'running', channelIds: [] })
  assert.ok(!render().includes('data-open="true"'))
  states.set('bot', { state: 'active', channelIds: ['elsewhere'] })
  assert.ok(!render().includes('data-open="true"'))
  states.set('bot', { state: 'active', channelIds: ['chat'] })
  assert.ok(render().includes('data-open="true"'))
})

test('the words of a turn answering elsewhere stay out of this chat', () => {
  states.set('bot', running({ channelIds: ['elsewhere'] }))
  const said = render()

  assert.ok(!said.includes('data-open="true"'))
  assert.ok(!said.includes('Checking how the Bot list is filtered'))
})

test('a described step is what hovering the dots says, not what the chat shows', () => {
  states.set('bot', running())
  const said = render()

  // The dots are the whole of it; seeing one step invites reading the next.
  assert.ok(said.includes('t-typing-dot'))
  assert.ok(said.includes('title="Checking how the Bot list is filtered"'))
  assert.ok(!said.includes('>Checking how the Bot list is filtered'))
  // Held on a question, the step is not running: the card in the chat answers it.
  states.set(
    'bot',
    running({ requests: [{ waitId: 'w', kind: 'agent-permission', createdAt: 1 }] }),
  )
  assert.ok(!render().includes('title='))
  // A tool that said nothing keeps its name out of the chat, hover and all.
  states.set('bot', running({ tools: [{ id: 'c', status: 'in_progress', title: 'Terminal' }] }))
  assert.ok(!render().includes('Terminal'))
})

test('idle, disconnected and reconnecting Bots do not look like they are composing', () => {
  for (const snapshot of [
    { state: 'idle' },
    { state: 'disconnected' },
    { state: 'active', phase: 'resume_disconnected' },
  ] as RuntimeExecution[]) {
    states.set('bot', snapshot)
    assert.ok(!render().includes('data-open="true"'))
  }
})
