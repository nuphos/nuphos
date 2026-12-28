import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeStatuses } from './runtimeStatuses'

// A Windows computer, read once when `lib/platform` loads.
const dom = new Window({
  settings: {
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  },
})
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

mock.module('../../settings/InstallAgentButton', () => ({ InstallButton: () => null }))

const { RuntimeGroups } = await import('./LocalRuntimes')
const { LOCAL_AGENT_PROVIDERS } = await import('../../../api/local-agent-providers')
const { createRoot } = await import('react-dom/client')

test('on Windows, the runtimes not installed leave out Cursor, CodeBuddy, MiniMax Code and GitHub Copilot', async () => {
  const statuses = Object.fromEntries(
    LOCAL_AGENT_PROVIDERS.map((provider) => [provider, 'missing']),
  ) as RuntimeStatuses
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(createElement(RuntimeGroups, { statuses })))

  try {
    const names = [...container.querySelectorAll('li')].map((li) => li.textContent?.trim())
    const listed = (name: string) => names.some((each) => each?.startsWith(name))

    assert.ok(listed('Claude Code'), 'a runtime Windows can install is listed')
    assert.ok(!listed('Cursor'), 'Cursor is not offered on Windows')
    assert.ok(!listed('CodeBuddy'), 'CodeBuddy is not offered on Windows')
    assert.ok(!listed('MiniMax'), 'MiniMax Code is not offered on Windows')
    assert.ok(!listed('GitHub Copilot'), 'GitHub Copilot is not offered on Windows')
  } finally {
    await act(() => root.unmount())
  }
})
