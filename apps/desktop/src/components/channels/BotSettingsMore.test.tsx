import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const saved: unknown[][] = []

mock.module('../../api', () => ({
  api: {
    agentResolveBotPersona: async (text: string, persona?: string) =>
      persona
        ? { current: persona, instructions: `${text}\n\nPersonality: ${persona}` }
        : { current: null, overBy: {} },
    agentSetBotInstructions: async (...args: unknown[]) => {
      saved.push(args)

      return { instructions: args[1] }
    },
  },
}))
mock.module('../agent/BotPersonaField', () => ({
  BotPersonaField: ({ onChange }: { onChange: (persona: string) => void }) =>
    createElement('button', { type: 'button', onClick: () => onChange('concise') }, 'Concise'),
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
