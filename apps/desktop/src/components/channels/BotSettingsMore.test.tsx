import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const saved: unknown[][] = []
// Requests held back until a test lets them answer.
let holding = false
const held: (() => void)[] = []
const answer = () =>
  holding ? new Promise<void>((resolve) => held.push(resolve)) : Promise.resolve()

mock.module('../../api', () => ({
  api: {
    agentResolveBotPersona: async (text: string, persona?: string) => {
      if (!persona) return { current: null, overBy: {} }
      await answer()

      return { current: persona, instructions: `${text}\n\nPersonality: ${persona}` }
    },
    agentSetBotInstructions: async (...args: unknown[]) => {
      saved.push(args)
      await answer()

      return { instructions: args[1] }
    },
  },
}))
mock.module('../agent/BotPersonaField', () => ({
  BotPersonaField: ({
    onChange,
    disabled,
  }: {
    onChange: (persona: string) => void
    disabled: boolean
  }) =>
    createElement(
      'button',
      { type: 'button', disabled, onClick: () => onChange('concise') },
      'Concise',
    ),
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => undefined } }))
mock.module('./BotTriggers', () => ({ BotTriggers: () => null }))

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

const { createRoot } = await import('react-dom/client')
const { BotSettingsMore } = await import('./BotSettingsMore')

test('picking a personality rewrites the instructions and saves them at once', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(BotSettingsMore, {
          teamId: 'team-1',
          bot: 'bot-1',
          title: 'Pip',
          instructions: 'Be brief.',
          onEdited: () => {},
        }),
      )
    })
    const concise = container.querySelector('button') as unknown as HTMLElement

    await act(async () => {
      concise.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(saved, [['bot-1', 'Be brief.\n\nPersonality: concise', 'team-1']])
  } finally {
    await act(() => root.unmount())
  }
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const release = () =>
  act(async () => {
    held.shift()?.()
    await settle()
  })

async function mount() {
  saved.length = 0
  held.length = 0
  holding = true
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const show = (instructions: string, bot = 'bot-1') =>
    act(async () => {
      root.render(
        createElement(BotSettingsMore, {
          key: bot,
          teamId: 'team-1',
          bot,
          title: 'Pip',
          instructions,
          onEdited: () => {},
        }),
      )
      await settle()
    })
  const box = () => container.querySelector('textarea') as unknown as HTMLTextAreaElement
  const type = (text: string) =>
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')

      setValue?.set?.call(box(), text)
      box().dispatchEvent(new dom.InputEvent('input', { bubbles: true }) as unknown as Event)
    })
  const blur = () =>
    act(async () => {
      box().dispatchEvent(new dom.FocusEvent('focusout', { bubbles: true }) as unknown as Event)
      await settle()
    })
  const pick = () => container.querySelector('button') as unknown as HTMLButtonElement
  const done = async () => {
    holding = false
    await act(() => root.unmount())
    container.remove()
  }

  await show('A')

  return { show, box, type, blur, pick, done }
}

test('text typed while a save is on its way stays, and is saved next', async () => {
  const view = await mount()

  try {
    await view.type('B')
    await view.blur()
    await view.type('C')
    await release()
    await view.show('B')
    assert.equal(view.box().value, 'C')
    await view.blur()
    assert.deepEqual(
      saved.map((args) => args[1]),
      ['B', 'C'],
    )
    await release()
  } finally {
    await view.done()
  }
})

test('undoing an edit while its save is on its way saves the undo', async () => {
  const view = await mount()

  try {
    await view.type('B')
    await view.blur()
    await view.type('A')
    await view.blur()
    await release()
    await release()
    assert.deepEqual(
      saved.map((args) => args[1]),
      ['B', 'A'],
    )
  } finally {
    await view.done()
  }
})

test('a personality pick is locked while it applies, and never lands on another Bot', async () => {
  const view = await mount()

  try {
    await act(() => view.pick().click())
    assert.equal(view.pick().disabled, true)
    assert.equal(view.box().readOnly, true)
    await view.show('Other', 'bot-2')
    assert.equal(view.pick().disabled, false)
    await release()
    await release()
    assert.equal(view.box().value, 'Other')
    assert.deepEqual(
      saved.map((args) => args[0]),
      ['bot-1'],
    )
  } finally {
    await view.done()
  }
})

test('newer listed instructions show until the owner edits them, then the edit is saved', async () => {
  const view = await mount()

  try {
    await view.show('Written elsewhere.')
    assert.equal(view.box().value, 'Written elsewhere.')
    await view.type('My edit.')
    await view.show('Written again.')
    assert.equal(view.box().value, 'My edit.')
    await view.blur()
    assert.deepEqual(saved, [['bot-1', 'My edit.', 'team-1']])
    await release()
  } finally {
    await view.done()
  }
})
