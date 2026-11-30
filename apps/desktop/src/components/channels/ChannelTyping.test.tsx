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
const render = (botId?: string) =>
  renderToStaticMarkup(createElement(Typing, { agents, channelId: 'chat', botId }))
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

test('a private Bot working on an external event still shows its in-chat indicator', () => {
  states.set('bot', { state: 'active', phase: 'running', channelIds: [] })
  assert.ok(render('bot').includes('data-open="true"'))
})

test('group chats do not show an unrelated active agent, but do show channel work', () => {
  states.set('bot', { state: 'active', channelIds: ['elsewhere'] })
  assert.ok(!render().includes('data-open="true"'))
  states.set('bot', { state: 'active', channelIds: ['chat'] })
  assert.ok(render().includes('data-open="true"'))
})

test("a described step is shown in the Bot's own words, in place of the dots", () => {
  states.set('bot', running())
  const said = render('bot')

  assert.ok(said.includes('Checking how the Bot list is filtered'))
  assert.ok(!said.includes('t-typing-dot'))
  // One line, cut where the bubble ends, with the whole of it in the tooltip.
  assert.ok(said.includes('whitespace-nowrap'))
  assert.ok(said.includes('title="Checking how the Bot list is filtered"'))
  // Blocked on a question, the step is not running: the dots stand instead.
  states.set(
    'bot',
    running({ requests: [{ waitId: 'w', kind: 'agent-permission', createdAt: 1 }] }),
  )
  assert.ok(render('bot').includes('t-typing-dot'))
  // A tool that said nothing keeps its name out of the chat.
  states.set('bot', running({ tools: [{ id: 'c', status: 'in_progress', title: 'Terminal' }] }))
  const bare = render('bot')

  assert.ok(bare.includes('t-typing-dot'))
  assert.ok(!bare.includes('Terminal'))
})

test('idle, disconnected and reconnecting Bots do not look like they are composing', () => {
  for (const snapshot of [
    { state: 'idle' },
    { state: 'disconnected' },
    { state: 'active', phase: 'resume_disconnected' },
  ] as RuntimeExecution[]) {
    states.set('bot', snapshot)
    assert.ok(!render('bot').includes('data-open="true"'))
  }
})
