import assert from 'node:assert/strict'

import { afterAll, beforeEach, mock, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentMessageReaction } from '../../api'

const saved: unknown[] = []
const failed: string[] = []
let refuse = false
const requests: ReturnType<typeof Promise.withResolvers<void>>[] = []

mock.module('../../api', () => ({
  api: {
    agentSetMessageReaction: (input: unknown) => {
      saved.push(input)

      return (
        requests.shift()?.promise ??
        (refuse ? Promise.reject(new Error('too_many_reactions')) : Promise.resolve({}))
      )
    },
  },
}))
mock.module('../ui/toast', () => ({
  toast: { apiError: (title: string) => failed.push(title) },
}))

// Loaded before the DOM is in place, so the app's language settles on English.
const emojiData = await import('./emojiData')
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
  requests.length = 0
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

let nextId = 0
const mount = async (reactions: AgentMessageReaction[] | undefined, canReact = true) => {
  const id = String(++nextId)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = (next: AgentMessageReaction[] | undefined) =>
    act(() =>
      root.render(
        createElement(ReactionChips, {
          target: canReact ? target : undefined,
          message: { id, reactions: next },
        }),
      ),
    )

  await render(reactions)

  return {
    id,
    container,
    render,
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
        messageId: view.id,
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

test('an older failure leaves newer picks and other people’s updates intact', async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const view = await mount([
    { emoji: '👍', by: [mei] },
    { emoji: '🎉', by: [scribe] },
  ])

  requests.push(first, second)
  try {
    await act(async () => view.chip('👍').click())
    await act(async () => view.chip('🎉').click())
    assert.deepEqual(view.chips(), ['👍2', '🎉2'])
    await view.render([
      { emoji: '👍', by: [mei, scribe] },
      { emoji: '🎉', by: [scribe, viewer] },
    ])
    assert.deepEqual(view.chips(), ['👍3', '🎉2'])
    await act(async () => second.resolve())
    await act(async () => first.reject(new Error('offline')))
    assert.deepEqual(view.chips(), ['👍2', '🎉2'])
    assert.equal(view.chip('👍').getAttribute('aria-pressed'), 'false')
    assert.equal(view.chip('🎉').getAttribute('aria-pressed'), 'true')
    assert.equal(failed.length, 1)
  } finally {
    await view.unmount()
  }
})

test('rapid toggles paint immediately but save in click order for the same emoji', async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const view = await mount([{ emoji: '👌', by: [mei] }])

  requests.push(first, second)
  try {
    await act(async () => view.chip('👌').click())
    assert.deepEqual(view.chips(), ['👌2'])
    await act(async () => view.chip('👌').click())
    assert.deepEqual(view.chips(), ['👌1'])
    assert.equal(saved.length, 1)
    await act(async () => first.resolve())
    assert.equal(saved.length, 2)
    await view.render([{ emoji: '👌', by: [mei, viewer] }])
    assert.deepEqual(view.chips(), ['👌1'])
    await act(async () => second.reject(new Error('offline')))
    assert.deepEqual(view.chips(), ['👌2'])
  } finally {
    await view.unmount()
  }
})

test('the add button warms bundled emoji data on pointer entry and keyboard focus', async () => {
  const load = spyOn(emojiData, 'loadEmojiData')
  const view = await mount([{ emoji: '👌', by: [viewer] }])

  try {
    const button = view.container.querySelector('button[aria-label="Add reaction"]')!

    assert.equal(load.mock.calls.length, 0)
    await act(async () => {
      button.dispatchEvent(new dom.PointerEvent('pointerover', { bubbles: true }))
      button.focus()
    })
    assert.equal(load.mock.calls.length, 2)
    assert.equal(load.mock.results[0]?.value, load.mock.results[1]?.value)
    await load.mock.results[0]?.value
    assert.equal(view.container.querySelector('[data-reaction-picker]'), null)
  } finally {
    load.mockRestore()
    await view.unmount()
  }
})

test('selected and neutral chips share dimensions across a two-digit count', async () => {
  const by = Array.from({ length: 9 }, (_, i) => ({ ...mei, id: String(i) }))
  const view = await mount([{ emoji: '👌', by }])

  try {
    const chip = view.chip('👌')

    assert.match(chip.className, /border-line-control/)
    await act(async () => chip.click())
    assert.equal(view.chip('👌'), chip)
    assert.equal(chip.textContent, '👌10')
    assert.ok(chip.lastElementChild?.classList.contains('min-w-[2ch]'))
    assert.match(chip.className, /border-transparent/)
    assert.match(chip.className, /h-7/)
    assert.ok(chip.classList.contains('px-2.5'))
    assert.ok(chip.classList.contains('bg-data-1/10'))
    assert.match(chip.className, /focus-visible:ring-2/)
    assert.equal(chip.getAttribute('aria-pressed'), 'true')
  } finally {
    await view.unmount()
  }
})
