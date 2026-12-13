import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const opened: string[][] = []

mock.module('../../../api', () => ({
  api: {
    agentRenameConversation: async () => ({ title: 'Pip' }),
  },
}))
mock.module('../../Modal', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
}))
mock.module('../../ui/toast', () => ({ toast: { apiError: () => undefined } }))
mock.module('../../channels/botChannel', () => ({
  openBotSettingsInApp: (...args: string[]) => {
    opened.push(args)
  },
}))
mock.module('../useTeamDirectory', () => ({ useTeamDirectory: () => [] }))
// React reads the DOM it runs in once, on import: its change events need the window first.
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
const { receiveAgentAvatars } = await import('../../../lib/agentAvatarChoices')
const { EditableConversationTitle } = await import('./ConversationTitleEditor')

test('Edit Bot opens that Bot’s settings instead of a dialog', async () => {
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
        createElement(EditableConversationTitle, {
          sessionId: 'bot-1',
          teamId: 'team-1',
          title: 'Pip',
          canRename: true,
        }),
      ),
    )
    const button = container.querySelector('button') as unknown as HTMLElement

    await act(() => button.click())
    assert.equal(container.querySelector('[role="dialog"]'), null)
    assert.deepEqual(opened, [['team-1', 'bot-1']])
  } finally {
    await act(() => root.unmount())
  }
})
