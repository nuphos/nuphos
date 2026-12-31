import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeControl } from './RuntimeSelector'
import type { ComputerNotice } from './useComputerNotice'
import type { RuntimeInstance } from '../../../types/runtime'

// Only the hooks that reach the API are stood in for; the banner's own words are real.
const noop = () => null

mock.module('./usePickerFixes', () => ({
  usePickerFixes: () => ({ fixes: { run: noop }, dialogs: null }),
}))
// What the computer has to say is the test's own.
let notice: ComputerNotice | null = null

mock.module('./useComputerNotice', () => ({
  useComputerNotice: () => ({ notice, device: undefined, reload: noop }),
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

// The banner and the bar inside it turn from amber to red together, at 95%.
test('the free credit banner has the color of its bar', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const at = async (kind: 'creditLow' | 'creditOut', usedPercent: number) => {
    notice = {
      kind,
      label: 'New Mac',
      deviceId: 'local_new',
      usedPercent,
      remainingUsd: 1 - usedPercent / 100,
    }
    await act(() =>
      root.render(
        createElement(AgentStatusBanner, { control: on('local_new'), onSwitchAgent: noop }),
      ),
    )
    const icon = container.querySelector('[role=status] svg') as Element
    const fill = container.querySelector('[role=progressbar] > span') as Element

    return {
      icon: /text-(warning|error)/.exec(icon.getAttribute('class') ?? '')?.[1],
      border: /border-(warning|error)/.exec(
        icon.parentElement?.parentElement?.className ?? '',
      )?.[1],
      bar: /bg-(warning|error)/.exec(fill.className)?.[1],
      canPutAway: container.querySelector('[data-testid=creditLow-notice-dismiss]') !== null,
    }
  }
  const amber = { icon: 'warning', border: 'warning', bar: 'warning' }
  const red = { icon: 'error', border: 'error', bar: 'error' }

  try {
    assert.deepEqual(await at('creditLow', 80), { ...amber, canPutAway: true })
    assert.deepEqual(await at('creditLow', 94), { ...amber, canPutAway: true })
    assert.deepEqual(await at('creditLow', 95), { ...red, canPutAway: true })
    assert.deepEqual(await at('creditOut', 100), { ...red, canPutAway: false })
  } finally {
    notice = null
    await act(() => root.unmount())
  }
})
