import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'
import type { ReactElement } from 'react'

const dom = new Window()
// Nothing answers: what a test shows comes from the query cache it fills.
const neverResponds = () =>
  new Promise<never>(() => {
    /* Unrelated API calls stay pending. */
  })
const pending = new Proxy({}, { get: () => neverResponds })

Object.assign(dom, { api: pending })
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { queryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')
const { FreeCreditCard, FreeCreditCards } = await import('./BillingFreeCredit')
const { createRoot } = await import('react-dom/client')

async function render(element: ReactElement) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(createElement(QueryClientProvider, { client: queryClient }, element)))

  return {
    container,
    text: () => container.textContent ?? '',
    button: (name: string) =>
      [...container.querySelectorAll('button')].find((button) => button.textContent === name),
    bar: () => container.querySelector('[role="progressbar"]'),
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

const BOX = 'Pied Piper Box'
const HELPER =
  'A one-time credit for OpenCode on Pied Piper Box, using DeepSeek V4.1 Flash. It doesn’t reset.'

const boxAgent = (box: boolean): RuntimeInstance => ({
  id: 'oc',
  provider: 'opencode',
  label: 'OpenCode',
  status: 'active',
  kind: 'local',
  local: {
    ownerUserId: 'richard',
    deviceId: 'box-1',
    deviceLabel: BOX,
    online: true,
    signedIn: true,
    ...(box ? { box: { provider: 'instabox' as const } } : {}),
  },
  createdAt: '2026-01-01T00:00:00.000Z',
})
const creditQuota = (
  remainingUsd: number,
  usedPercent: number,
  limitUsd?: number,
): RuntimeQuota => ({
  runtimeId: 'oc',
  provider: 'opencode',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  available: true,
  windows: [
    {
      id: 'free_credit',
      label: 'Free credit',
      usedPercent,
      resetsAt: null,
      remainingUsd,
      ...(limitUsd === undefined ? {} : { limitUsd }),
    },
  ],
})
const GIFT = 'openrouter/deepseek/deepseek-v4.1-flash'
/** The model the Box's OpenCode answers with, as its model settings say. */
const answersWith = (model: string | null) =>
  queryClient.setQueryData(queryKeys.runtimeModel('team', 'oc'), model)

test('#5562: no Box with free credit, or no reading yet, shows no card at all', async () => {
  for (const [instances, quotas] of [
    // Nothing loaded yet: no placeholder while the reading is on its way.
    [undefined, undefined],
    // An OpenCode on a computer of one's own has no free credit.
    [[boxAgent(false)], [creditQuota(0.73, 27)]],
    // A Box whose credit could not be read reports none.
    [[boxAgent(true)], []],
  ] as const) {
    if (instances) queryClient.setQueryData(queryKeys.runtimeInstances('team'), instances)
    if (quotas) queryClient.setQueryData(queryKeys.runtimeQuotas('team'), quotas)
    const view = await render(createElement(FreeCreditCards, { teamId: 'team', isAdmin: true }))

    assert.equal(view.container.innerHTML, '')
    await view.unmount()
    queryClient.clear()
  }
})

test('#5562: a Box with free credit gets its card, read from the usage the picker reads', async () => {
  queryClient.setQueryData(queryKeys.runtimeInstances('team'), [boxAgent(true)])
  queryClient.setQueryData(queryKeys.runtimeQuotas('team'), [creditQuota(0.734, 26.6)])
  answersWith(GIFT)
  const view = await render(createElement(FreeCreditCards, { teamId: 'team', isAdmin: true }))

  // An older backend sends no limit: the gift's dollar.
  assert.ok(view.text().startsWith('Free model credit$0.73 of $1.00 left'))
  assert.ok(view.text().includes(HELPER))
  await view.unmount()
  queryClient.clear()
})

test('#5562: the total is the key’s own limit when the backend sends it', async () => {
  queryClient.setQueryData(queryKeys.runtimeInstances('team'), [boxAgent(true)])
  queryClient.setQueryData(queryKeys.runtimeQuotas('team'), [creditQuota(0.18, 40, 0.3)])
  answersWith(GIFT)
  const view = await render(createElement(FreeCreditCards, { teamId: 'team', isAdmin: true }))

  assert.ok(view.text().startsWith('Free model credit$0.18 of $0.30 left'))
  await view.unmount()
  queryClient.clear()
})

test('#5562: a Box whose OpenCode left the free model, or has not said, shows no card', async () => {
  for (const model of ['anthropic/claude-sonnet-4.6', null, undefined]) {
    queryClient.setQueryData(queryKeys.runtimeInstances('team'), [boxAgent(true)])
    // Even used up: the credit no longer matters to that Box.
    queryClient.setQueryData(queryKeys.runtimeQuotas('team'), [creditQuota(0, 100)])
    if (model !== undefined) answersWith(model)
    const view = await render(createElement(FreeCreditCards, { teamId: 'team', isAdmin: true }))

    assert.equal(view.container.innerHTML, '', String(model))
    await view.unmount()
    queryClient.clear()
  }
})

test('#5562: plenty left: the amount and the bar, with nothing to do', async () => {
  const view = await render(
    createElement(FreeCreditCard, {
      box: BOX,
      credit: { remainingUsd: 0.734, usedPercent: 26.6 },
      connect: { kind: 'can', run: () => {} },
    }),
  )

  assert.equal(view.text(), `Free model credit$0.73 of $1.00 left${HELPER}`)
  assert.equal(view.bar()?.getAttribute('aria-valuenow'), '73')
  assert.match(view.bar()?.className ?? '', /bg-surface-canvas/)
  assert.equal(view.container.querySelector('button'), null)
  await view.unmount()
})

test('#5562: running low: a warning and a secondary Connect a model that signs OpenCode in', async () => {
  let connected = 0
  const view = await render(
    createElement(FreeCreditCard, {
      box: BOX,
      credit: { remainingUsd: 0.186, usedPercent: 81.4 },
      connect: { kind: 'can', run: () => connected++ },
    }),
  )

  assert.ok(view.text().includes('$0.18 of $1.00 left'))
  assert.ok(
    view
      .text()
      .includes(
        'Running low. Connect a model of your own to keep the computer’s OpenCode answering.',
      ),
  )
  assert.ok(view.text().includes('Opens OpenCode’s sign-in on Pied Piper Box.'))
  assert.equal(view.bar()?.getAttribute('aria-valuenow'), '18')
  const button = view.button('Connect a model')

  assert.ok(button)
  await act(() => (button as unknown as HTMLElement).click())
  assert.equal(connected, 1)
  await view.unmount()
})

test('#5562: used up: an empty red bar and a primary Connect a model', async () => {
  const lowButton = await render(
    createElement(FreeCreditCard, {
      box: BOX,
      credit: { remainingUsd: 0.186, usedPercent: 81.4 },
      connect: { kind: 'can', run: () => {} },
    }),
  )
  const secondary = lowButton.button('Connect a model')?.className
  const view = await render(
    createElement(FreeCreditCard, {
      box: BOX,
      credit: { remainingUsd: 0.004, usedPercent: 99.6 },
      connect: { kind: 'can', run: () => {} },
    }),
  )

  assert.ok(view.text().includes('$0.00 of $1.00 left'))
  assert.ok(view.text().includes('Used up. Pied Piper Box’s free model can’t answer anymore.'))
  assert.equal(view.bar()?.getAttribute('aria-valuenow'), '0')
  assert.match(view.bar()?.className ?? '', /bg-error\/30/)
  const primary = view.button('Connect a model')?.className

  assert.ok(primary)
  assert.notEqual(primary, secondary, 'used up asks louder than running low')
  await lowButton.unmount()
  await view.unmount()
})

test("#5562: someone who can't sign the Box in is told who can, as the banner gates it", async () => {
  for (const [owner, line] of [
    [
      'richard.hendricks@example.com',
      'Only richard.hendricks@example.com can connect a model on Pied Piper Box.',
    ],
    [null, 'Only those who manage Pied Piper Box can connect a model on it.'],
  ] as const) {
    const view = await render(
      createElement(FreeCreditCard, {
        box: BOX,
        credit: { remainingUsd: 0, usedPercent: 100 },
        connect: { kind: 'ask', owner },
      }),
    )

    assert.equal(view.button('Connect a model'), undefined)
    assert.ok(view.text().includes(line))
    await view.unmount()
  }
})
