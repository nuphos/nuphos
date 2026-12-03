import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeControl } from './RuntimeSelector'
import type { RuntimeInstance } from '../../../types/runtime'

// Only the hooks that reach the API are stood in for; the banner's own words are real.
const noop = () => null

mock.module('./usePickerFixes', () => ({
  usePickerFixes: () => ({ fixes: { run: noop }, dialogs: null }),
}))
mock.module('./useComputerNotice', () => ({
  useComputerNotice: () => ({ notice: null, device: undefined, reload: noop }),
}))
mock.module('./useShareApprovalWait', () => ({ useShareApprovalWait: () => null }))
mock.module('./signInAsks', () => ({
  rememberSignInAsk: noop,
  useSignInRequest: noop,
  useAskedName: noop,
}))
mock.module('./useOutdatedFix', () => ({ useOutdatedFix: () => ({ dialog: null }) }))
mock.module('./useClearCachesFix', () => ({
  useClearCachesFix: () => ({ clear: undefined, dialog: null }),
}))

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
const { AgentStatusBanner } = await import('./ReadOnlyNotice')

const agent = (id: string, deviceLabel: string, online: boolean) =>
  ({
    id,
    provider: 'claude-code',
    label: `Claude Code in ${deviceLabel}`,
    status: 'active',
    kind: 'local',
    local: { deviceId: id, deviceLabel, online, signedIn: true },
  }) as unknown as RuntimeInstance

const options = [agent('local_old', 'Old Mac', false), agent('local_new', 'New Mac', true)]
const on = (id: string): RuntimeControl => {
  const picked = options.find((option) => option.id === id) as RuntimeInstance

  return {
    value: { id, provider: picked.provider, label: picked.label },
    options,
    onSelect: noop,
  }
}

// A Bot moved off its offline computer: the banner closes, and it closes on what it said,
// not on a claim that the computer it moved to is offline.
test('moving off an offline computer closes the banner on the old computer’s words', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const banner = () => container.querySelector('[role=status]') as Element
  const render = (control: RuntimeControl) =>
    act(() => root.render(createElement(AgentStatusBanner, { control, onSwitchAgent: noop })))

  await render(on('local_old'))
  assert.equal(banner().getAttribute('aria-hidden'), 'false')
  assert.match(banner().textContent ?? '', /Old Mac is offline\./)

  await render(on('local_new'))
  assert.equal(banner().getAttribute('aria-hidden'), 'true')
  assert.doesNotMatch(banner().textContent ?? '', /New Mac/)
  assert.match(banner().textContent ?? '', /Old Mac is offline\./)

  await act(() => root.unmount())
})
