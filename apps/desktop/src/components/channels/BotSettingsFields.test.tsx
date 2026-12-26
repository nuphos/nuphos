import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const saved: unknown[][] = []
const instructions: unknown[][] = []
const renamed: unknown[][] = []

mock.module('../../api', () => ({
  api: {
    agentRenameConversation: async (...args: unknown[]) => {
      renamed.push(args)

      return { title: args[1] }
    },
    agentSetConversationAvatar: async (...args: unknown[]) => {
      saved.push(args)
    },
    agentSetBotInstructions: async (...args: unknown[]) => {
      instructions.push(args)

      return { instructions: args[1] }
    },
    agentListTriggers: async () => [],
    agentListConversations: async () => ({ conversations: [], nextCursor: null }),
    openSessionDesktop: async () => {},
  },
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => undefined } }))
mock.module('../agent/BotAvatarImage', () => ({ BotAvatarImage: () => null }))
mock.module('./BotTriggers', () => ({ BotTriggers: () => null }))
mock.module('../agent/useTeamDirectory', () => ({ useTeamDirectory: () => [] }))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))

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
const { receiveAgentAvatars, agentAvatarBackground } = await import('../../lib/agentAvatarChoices')
const { BotSettingsFields } = await import('./BotSettingsFields')
const { BotSettingsMore } = await import('./BotSettingsMore')

test('the panel saves a new background at once, and instructions when the field is left', async () => {
  receiveAgentAvatars(
    [{ sessionId: 'bot-1', avatar: '07-ada', avatarBackground: 'sky' }],
    Date.now(),
  )
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(
        createElement(
          'div',
          null,
          createElement(BotSettingsFields, {
            teamId: 'team-1',
            bot: 'bot-1',
            title: 'Pip',
            canOpenDesktop: false,
            onEdited: () => {},
          }),
          createElement(BotSettingsMore, {
            teamId: 'team-1',
            bot: 'bot-1',
            title: 'Pip',
            instructions: 'Be brief.',
            onEdited: () => {},
          }),
        ),
      ),
    )
    const openFace = container.querySelector(
      '[aria-label="Change avatar"]',
    ) as unknown as HTMLElement

    assert.ok(openFace, 'the face is a button, not a grid')
    await act(() => openFace.click())
    const backgrounds = dom.document.querySelector('[role="radiogroup"][aria-label="Background"]')

    assert.ok(backgrounds, 'the face popover offers a background')
    assert.equal(
      backgrounds.querySelector('[aria-checked="true"]')?.getAttribute('aria-label'),
      'Sky',
    )
    assert.match(container.textContent ?? '', /Instructions/)
    const mint = backgrounds.querySelector('[aria-label="Mint"]') as unknown as HTMLElement

    await act(async () => {
      mint.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(saved, [], 'a tint is kept until the picker closes')
    await act(async () => {
      openFace.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(saved, [['bot-1', '07-ada', 'team-1', 'mint']])
    assert.equal(agentAvatarBackground('bot-1'), 'mint')
    const textarea = container.querySelector('textarea') as unknown as HTMLTextAreaElement
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')

    assert.equal(textarea.value, 'Be brief.')
    await act(() => {
      setValue?.set?.call(textarea, 'Be brief and kind.')
      textarea.dispatchEvent(new dom.InputEvent('input', { bubbles: true }))
    })
    assert.equal(textarea.value, 'Be brief and kind.')
    await act(async () => {
      textarea.dispatchEvent(new dom.FocusEvent('focusout', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(instructions, [['bot-1', 'Be brief and kind.', 'team-1']])
  } finally {
    await act(() => root.unmount())
  }
})

function setControlValue(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    control instanceof dom.HTMLTextAreaElement
      ? dom.HTMLTextAreaElement.prototype
      : dom.HTMLInputElement.prototype
  const setValue = Object.getOwnPropertyDescriptor(proto, 'value')

  setValue?.set?.call(control, value)
  control.dispatchEvent(new dom.InputEvent('input', { bubbles: true }))
}

test('the name saves on Enter, restores when it is empty, and Escape cancels', async () => {
  renamed.length = 0
  receiveAgentAvatars([{ sessionId: 'bot-1', avatar: '07-ada' }], Date.now())
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(
        createElement(BotSettingsFields, {
          teamId: 'team-1',
          bot: 'bot-1',
          title: 'Pip',
          canOpenDesktop: false,
          onEdited: () => {},
        }),
      ),
    )
    const edit = () => container.querySelector('[aria-label="Edit"]') as unknown as HTMLElement

    await act(() => edit().click())
    const input = container.querySelector('input') as unknown as HTMLInputElement

    await act(() => {
      setControlValue(input, '   ')
      input.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    assert.equal(container.textContent?.includes('Pip'), true)
    assert.deepEqual(renamed, [])

    await act(() => edit().click())
    const again = container.querySelector('input') as unknown as HTMLInputElement

    await act(() => {
      setControlValue(again, 'Ada')
      again.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(container.querySelector('input'), null)
    assert.deepEqual(renamed, [])

    await act(() => edit().click())
    const named = container.querySelector('input') as unknown as HTMLInputElement

    await act(async () => {
      setControlValue(named, 'Ada')
      named.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(renamed, [['bot-1', 'Ada', 'team-1']])
  } finally {
    await act(() => root.unmount())
  }
})

test('instructions still waiting are saved for their Bot when it changes or the panel closes', async () => {
  instructions.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const more = (bot: string, text: string) =>
    createElement(BotSettingsMore, {
      key: bot,
      teamId: 'team-1',
      bot,
      title: 'Pip',
      instructions: text,
      onEdited: () => {},
    })

  try {
    await act(() => root.render(more('bot-1', 'Be brief.')))
    const textarea = container.querySelector('textarea') as unknown as HTMLTextAreaElement

    await act(() => setControlValue(textarea, 'Keep this'))
    await act(async () => {
      root.render(more('bot-2', 'Other'))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(instructions, [['bot-1', 'Keep this', 'team-1']])
    const next = container.querySelector('textarea') as unknown as HTMLTextAreaElement

    await act(() => setControlValue(next, 'Also this'))
    await act(async () => {
      root.unmount()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(instructions, [
      ['bot-1', 'Keep this', 'team-1'],
      ['bot-2', 'Also this', 'team-1'],
    ])
  } finally {
    container.remove()
  }
})
