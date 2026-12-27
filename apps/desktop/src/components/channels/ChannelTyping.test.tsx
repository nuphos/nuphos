import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ChannelAgent } from '../../api'
import type { RuntimeExecution } from '../../lib/runtimeExecution'

const states = new Map<string, RuntimeExecution>()
const noop = () => {}

// The shimmering line is the agent panel's, whose module graph reads this store
// as well; the whole of it stands in so the chat view renders on its own.
mock.module('../../lib/agentRuntimeStates', () => ({
  useAgentRuntimeStates: () => states,
  getRuntimeStates: () => states,
  runtimeStateOf: (id: string) => states.get(id),
  publishRuntimeStates: noop,
  subscribeRuntimeStates: () => noop,
}))
mock.module('../agent/AgentAvatar', () => ({ AgentAvatar: () => null }))
// The line cross-fades a step into the next, which leaves the words a frame
// behind; read straight through, a render says what it says.
mock.module('../../hooks/useTextSwap', () => ({
  useTextSwap: (text: string) => ({ ref: { current: null }, text }),
}))
const { Typing } = await import('./ChannelTyping')
const agents = [{ sessionId: 'bot', title: 'Atlas' }] as ChannelAgent[]
const render = () => renderToStaticMarkup(createElement(Typing, { agents, channelId: 'chat' }))
const times = (said: string, part: string) => said.split(part).length - 1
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

test("a described step is said in the chat, in the agent's own words", () => {
  states.set('bot', running())
  const said = render()

  // The words themselves, on the shimmering line: no dots, no bubble, no hover.
  assert.ok(said.includes('Checking how the Bot list is filtered'))
  assert.ok(said.includes('codex-shimmer-text'))
  assert.ok(!said.includes('t-typing-dot'))
  assert.ok(!said.includes('title='))
  // A tool that said nothing keeps its name out of the chat; until the agent
  // says what it is at, the line says it is thinking.
  states.set('bot', running({ tools: [{ id: 'c', status: 'in_progress', title: 'Terminal' }] }))
  const plain = render()

  assert.ok(!plain.includes('Terminal'))
  assert.ok(plain.includes('Thinking…'))
})

test('a turn held on a question says nothing in the chat', () => {
  // The card it put in the chat answers it, and the call it holds is not work:
  // `pending` reads as running, so without this the held tool's words shimmer.
  states.set('bot', running())
  assert.ok(render().includes('Checking how the Bot list is filtered'))
  states.set(
    'bot',
    running({
      tools: [
        {
          id: 'c',
          status: 'pending',
          title: 'Bash',
          description: 'Removing the stale release tags',
        },
      ],
      requests: [{ waitId: 'w', kind: 'agent-permission', ref: 'c', createdAt: 1 }],
    }),
  )
  const said = render()

  assert.ok(!said.includes('data-open="true"'))
  assert.ok(!said.includes('Removing the stale release tags'))
  // The words it held before are gone with the line, not kept for the next turn.
  assert.ok(!said.includes('Checking how the Bot list is filtered'))
})

test('a crowd at work is one line that names it, not a line each', () => {
  const crew = ['Jack', 'Jesse', 'Lily', 'Noor', 'Pedro', 'Rae'].map(
    (title, index) => ({ sessionId: `bot-${String(index)}`, title }) as ChannelAgent,
  )
  const working = (count: number) => {
    states.clear()
    for (const agent of crew.slice(0, count)) states.set(agent.sessionId, running())

    return renderToStaticMarkup(createElement(Typing, { agents: crew, channelId: 'chat' }))
  }

  // One at work keeps the line it had: its face, and the step in its own words.
  const alone = working(1)

  assert.equal(times(alone, 'role="status"'), 1)
  assert.ok(alone.includes('Checking how the Bot list is filtered'))
  // Two: still one line. It names them both — one step cannot speak for two.
  const pair = working(2)

  assert.equal(times(pair, 'role="status"'), 1)
  assert.ok(pair.includes('Jack and Jesse are working…'))
  assert.ok(!pair.includes('Checking how the Bot list is filtered'))
  assert.equal(times(pair, 'data-chat-face'), 2)
  // Six: one line again, the rest counted, and the faces capped at the cluster's three.
  const six = working(6)

  assert.equal(times(six, 'role="status"'), 1)
  assert.ok(six.includes('Jack, Jesse and 4 others are working…'))
  assert.equal(times(six, 'data-chat-face'), 3)
  // One of them stops: the line counts down rather than splitting into five.
  assert.ok(working(5).includes('Jack, Jesse and 3 others are working…'))
  assert.ok(working(3).includes('Jack, Jesse and 1 other are working…'))
  // Down to one, the line says what that one is doing again.
  assert.ok(working(1).includes('Checking how the Bot list is filtered'))
})

test('words a crowd said are not kept for the one Bot left working', async () => {
  // Held words belong to whoever said them, and that only shows across renders:
  // `renderToStaticMarkup` starts from empty state every call, so this one mounts
  // a root and renders into it twice.
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const pair = [
    { sessionId: 'jack', title: 'Jack' },
    { sessionId: 'jesse', title: 'Jesse' },
  ] as ChannelAgent[]
  const show = () =>
    act(() => root.render(createElement(Typing, { agents: pair, channelId: 'chat' })))

  try {
    states.clear()
    states.set('jack', running())
    states.set('jesse', running())
    await show()
    assert.ok(container.innerHTML.includes('Jack and Jesse are working…'))
    // Jesse stops, and Jack's own call describes nothing. A sentence about the two
    // of them is not his to go on saying beside his face alone.
    states.delete('jesse')
    states.set('jack', running({ tools: [{ id: 'c', status: 'in_progress', title: 'Terminal' }] }))
    await show()
    assert.ok(!container.innerHTML.includes('Jack and Jesse are working…'))
    assert.ok(container.innerHTML.includes('Thinking…'))
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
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

test('fallbackBot reuses the Thinking… row when no live turn is typing and yields to live work', () => {
  states.set('bot', { state: 'idle' })
  const fallbackMarkup = renderToStaticMarkup(
    createElement(Typing, { agents, channelId: 'chat', fallbackBot: agents[0] }),
  )

  assert.ok(fallbackMarkup.includes('data-open="true"'))
  assert.ok(fallbackMarkup.includes('data-fallback="true"'))
  assert.ok(fallbackMarkup.includes('aria-label="Atlas is thinking"'))
  assert.ok(fallbackMarkup.includes('Thinking…'))
  assert.ok(fallbackMarkup.includes('codex-shimmer-text'))
  assert.ok(fallbackMarkup.includes('transition-delay:0ms'))

  // Live typing in this channel takes precedence over the fallback row.
  states.set('bot', running())
  const liveMarkup = renderToStaticMarkup(
    createElement(Typing, { agents, channelId: 'chat', fallbackBot: agents[0] }),
  )

  assert.ok(liveMarkup.includes('Checking how the Bot list is filtered'))
  assert.ok(!liveMarkup.includes('data-fallback="true"'))
  assert.ok(!liveMarkup.includes('Thinking…'))
})

test("a member who cannot read the Bot's session sees its turn from the chat's own listing", () => {
  states.clear()
  const listed = (runtimeState?: RuntimeExecution) =>
    renderToStaticMarkup(
      createElement(Typing, {
        agents: [{ sessionId: 'bot', title: 'Atlas', runtimeState }] as ChannelAgent[],
        channelId: 'chat',
      }),
    )

  assert.ok(!listed().includes('data-open="true"'), 'nothing listed, nothing shown')
  // All the listing says: the Bot is at work here, with none of its words.
  const atWork: RuntimeExecution = {
    state: 'active',
    schemaVersion: 2,
    phase: 'working',
    channelIds: ['chat'],
  }
  const said = listed(atWork)

  assert.ok(said.includes('data-open="true"'))
  assert.ok(said.includes('Thinking…'))
  // Their own reading of the session, where they have one, is the fuller and the newer.
  states.set('bot', { state: 'idle' })
  assert.ok(!listed(atWork).includes('data-open="true"'))
  states.clear()
})
