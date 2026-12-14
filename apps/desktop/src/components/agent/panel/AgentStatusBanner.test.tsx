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
// What the team says about a deleted free Box is read by this hook; here it is the test's own.
let boxDeleted = false

mock.module('./deletedFreeBox', () => ({ useDeletedFreeBox: () => boxDeleted }))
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

// A Task whose free Box the cleanup deleted says so, rather than that its share was removed.
test('a gone runtime on a deleted free Box says the computer was deleted', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const control = { ...on('local_old'), options: [], unavailable: true } as RuntimeControl
  const render = () =>
    act(() => root.render(createElement(AgentStatusBanner, { control, onSwitchAgent: noop })))
  const text = () => (container.querySelector('[role=status]') as Element).textContent ?? ''

  await render()
  assert.match(text(), /removed, or its computer is no longer shared with you/)
  boxDeleted = true
  await render()
  assert.match(text(), /free computer was shut down because it went unused for several days\./)
  assert.doesNotMatch(text(), /starting/)
  // It is not shown as the error it was, and it promises nothing.
  assert.equal(container.querySelector('[role=status] .animate-spin'), null)
  assert.equal(container.querySelector('[role=status] .text-error'), null)

  await act(() => root.unmount())
})

// #6838: a group chat's member Bot that cannot reply is named with why and what next, and its owner
// is offered the fix that reason calls for.
test('a member Bot that cannot reply says why and what next, and offers its fix', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  let fixed = 0
  const text =
    'Scribe: This Bot is signed out on its computer. Sign in again on its computer, or switch this Bot to another runtime.'
  const control: RuntimeControl = {
    value: null,
    statusOnly: true,
    offlineAgent: {
      kind: 'signIn',
      text,
      action: {
        label: 'Sign in again',
        run: () => {
          fixed += 1
        },
      },
    },
  }

  await act(() => root.render(createElement(AgentStatusBanner, { control, onSwitchAgent: noop })))
  const banner = container.querySelector('[role=status]') as Element
  const fix = [...banner.querySelectorAll('button')].find(
    (button) => button.textContent === 'Sign in again',
  )

  assert.equal(banner.getAttribute('aria-hidden'), 'false')
  assert.ok(banner.textContent?.includes(text), banner.textContent ?? '')
  assert.ok(fix, 'the owner is offered the fix')
  await act(() => (fix as unknown as HTMLElement).click())
  assert.equal(fixed, 1)

  await act(() => root.unmount())
})
