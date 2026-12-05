import assert from 'node:assert/strict'

import { afterAll, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentMessageReaction } from '../../api'

const saved: unknown[] = []
const failed: string[] = []
let refuse = false

mock.module('../../api', () => ({
  api: {
    agentSetMessageReaction: (input: unknown) => {
      saved.push(input)

      return refuse ? Promise.reject(new Error('too_many_reactions')) : Promise.resolve({})
    },
  },
}))
mock.module('../ui/toast', () => ({
  toast: { apiError: (title: string) => failed.push(title) },
}))

// Loaded before the DOM is in place, so the app's language settles on English.
const { ReactionChips } = await import('./MessageReactions')
const { recentReactions, rememberReaction, shownReactions, withReaction } =
  await import('./reactionStore')
const { createRoot } = await import('react-dom/client')

const dom = new Window()
const values = {
  window: dom,
  document: dom.document,
  localStorage: dom.localStorage,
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

afterAll(() => {
  for (const [key, descriptor] of originals)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
})

const mei = { type: 'user' as const, id: 'u-mei', name: 'Mei' }
const viewer = { type: 'user' as const, id: 'u-vita', name: 'Vita' }
const scribe = { type: 'agent' as const, id: 's-scribe', name: 'Scribe' }
const target = { teamId: 'team', sessionId: 'channel', viewer }

beforeEach(() => {
  saved.length = 0
  failed.length = 0
  refuse = false
})

test('withReaction adds or takes back the viewer’s own, in the server’s order', () => {
  const start: AgentMessageReaction[] = [
    { emoji: '👍', by: [mei] },
    { emoji: '🎉', by: [scribe] },
  ]

  assert.deepEqual(withReaction(start, '👍', viewer, true), [
    { emoji: '👍', by: [mei, viewer] },
    { emoji: '🎉', by: [scribe] },
  ])
  assert.deepEqual(withReaction(start, '👀', viewer, true).at(-1), { emoji: '👀', by: [viewer] })
  // Taking back the last one drops the emoji; someone else's stays.
  assert.deepEqual(withReaction([{ emoji: '👀', by: [viewer] }], '👀', viewer, false), [])
  assert.deepEqual(withReaction(start, '👍', viewer, false), start)
})

test('recent reactions start from defaults and keep the newest first, eight at most', () => {
  localStorage.clear()
  assert.deepEqual(recentReactions().slice(0, 2), ['👍', '❤️'])
  rememberReaction('🚀')
  rememberReaction('👍')
  assert.deepEqual(recentReactions().slice(0, 3), ['👍', '🚀', '❤️'])
  for (const emoji of ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣']) rememberReaction(emoji)
  assert.equal(recentReactions().length, 8)
  localStorage.setItem('nuphos.recentReactions', '{broken')
  assert.equal(recentReactions()[0], '👍')
})

const mount = async (reactions: AgentMessageReaction[] | undefined, canReact = true) => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = (next: AgentMessageReaction[] | undefined) =>
    act(() =>
      root.render(
        createElement(ReactionChips, {
          target: canReact ? target : undefined,
          message: { id: 'm1', reactions: next },
        }),
      ),
    )

  await render(reactions)

  return {
    container,
    chips: () =>
      [...container.querySelectorAll('[data-reactions] button[aria-pressed]')].map(
        (chip) => (chip as unknown as HTMLElement).textContent,
      ),
    chip: (emoji: string) =>
      [...container.querySelectorAll('button[aria-pressed]')].find((chip) =>
        chip.textContent?.startsWith(emoji),
      ) as unknown as HTMLElement,
    unmount: () => act(() => root.unmount()),
  }
}

test('chips show each emoji, how many and who; clicking one adds the viewer at once', async () => {
  const view = await mount([
    { emoji: '👍', by: [mei, scribe] },
    { emoji: '🎉', by: [viewer] },
  ])

  try {
    assert.deepEqual(view.chips(), ['👍2', '🎉1'])
    assert.equal(view.chip('🎉').getAttribute('aria-pressed'), 'true')
    assert.equal(view.chip('👍').getAttribute('aria-label'), 'Mei and Scribe reacted with 👍')
    assert.equal(view.chip('🎉').getAttribute('aria-label'), 'You reacted with 🎉')
    // The post's time tooltip stops at the chips, so it never covers who reacted.
    assert.equal(view.container.querySelector('[data-reactions]')?.getAttribute('title'), '')
    await act(async () => view.chip('👍').click())
    assert.deepEqual(view.chips(), ['👍3', '🎉1'])
    assert.deepEqual(saved, [
      {
        sessionId: 'channel',
        messageId: 'm1',
        emoji: '👍',
        add: true,
        teamId: 'team',
      },
    ])
    // Clicking your own takes it back.
    await act(async () => view.chip('🎉').click())
    assert.deepEqual(view.chips(), ['👍3'])
    assert.equal((saved[1] as { add: boolean }).add, false)
    assert.ok(view.container.querySelector('button[aria-label="Add reaction"]'))
  } finally {
    await view.unmount()
  }
})

test('a reaction that fails to save is taken back and said so', async () => {
  refuse = true
  const view = await mount([{ emoji: '👍', by: [mei] }])

  try {
    await act(async () => view.chip('👍').click())
    assert.deepEqual(view.chips(), ['👍1'])
    assert.equal(view.chip('👍').getAttribute('aria-pressed'), 'false')
    assert.deepEqual(failed, ['Could not save reaction'])
  } finally {
    await view.unmount()
  }
})

test('without a target the chips only show: nothing to click, no add button', async () => {
  const view = await mount([{ emoji: '👍', by: [mei] }], false)

  try {
    assert.equal(view.chip('👍').hasAttribute('disabled'), true)
    assert.equal(view.container.querySelector('button[aria-label="Add reaction"]'), null)
  } finally {
    await view.unmount()
  }
})

test('no reactions, no row', async () => {
  const view = await mount(undefined)

  try {
    assert.equal(view.container.querySelector('[data-reactions]'), null)
    assert.deepEqual(shownReactions('channel', 'none', undefined), [])
  } finally {
    await view.unmount()
  }
})
