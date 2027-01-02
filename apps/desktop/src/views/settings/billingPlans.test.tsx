import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { BoxPlan, BoxUsage } from '../../api/device-types'

const STARTER = { name: 'Starter', vcpus: 4, usdPerMonth: 20, recommended: false }
const PRO = { name: 'Pro', vcpus: 12, usdPerMonth: 60, recommended: true }
const PLANS = [STARTER, PRO].map((plan) => ({ ...plan, example: '', perks: [] }))
/** A team on Starter that has used all of it. */
const AT_LIMIT: BoxUsage = {
  limitVcpus: 4,
  subscribed: true,
  usedVcpus: 4,
  boxVcpus: 4,
  billingUrl: 'https://billing.test',
}
const LOADING = 'Loading…'
const UNREACHABLE = "Couldn't reach billing. Try again later."

let usage = AT_LIMIT
/** Settles the latest read of the plans. */
let plansRead = Promise.withResolvers<BoxPlan[]>()
const opened: unknown[] = []
const answers: Record<string, unknown> = {
  boxUsage: () => Promise.resolve(usage),
  boxPlans: () => {
    plansRead = Promise.withResolvers<BoxPlan[]>()

    return plansRead.promise
  },
  boxBillingPage: (...args: unknown[]) => {
    opened.push(args)

    return Promise.resolve({ url: 'https://portal.test' })
  },
  appOpenExternal: () => Promise.resolve(),
}
// Everything else the section reads stays pending.
const api = new Proxy(answers, {
  get: (known, name: string) => known[name] ?? (() => Promise.withResolvers().promise),
})

const dom = new Window()

Object.assign(dom, { api })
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
const { BillingSection } = await import('./BillingSection')
const { createRoot } = await import('react-dom/client')

async function open(next: Partial<BoxUsage>, isAdmin = true) {
  usage = { ...AT_LIMIT, ...next }
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(BillingSection, { teamId: 'team', isAdmin }),
      ),
    ),
  )
  const text = () => container.textContent ?? ''

  return {
    shows: (...parts: string[]) => {
      for (const part of parts) assert.ok(text().includes(part), `shows "${part}": ${text()}`)
    },
    hides: (...parts: string[]) => {
      for (const part of parts) assert.ok(!text().includes(part), `hides "${part}": ${text()}`)
    },
    click: async (name: string) => {
      const button = [...container.querySelectorAll('button')].find((b) => b.textContent === name)

      assert.ok(button, `a button named "${name}"`)
      await act(() => (button as unknown as HTMLElement).click())
    },
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

const sell = (plans: BoxPlan[]) => act(async () => plansRead.resolve(plans))
const fail = () => act(async () => plansRead.reject(new Error('down')))

test('a team without a plan waits for the plans, can retry a failed read, then sees them', async () => {
  const page = await open({ subscribed: false, limitVcpus: 0, usedVcpus: 0 })

  page.shows(LOADING)
  page.hides(UNREACHABLE, 'Start with')
  await fail()
  page.shows(UNREACHABLE)
  await page.click('Retry')
  await sell(PLANS)
  page.shows('Start with Starter', 'Start with Pro')
  page.hides(UNREACHABLE, LOADING)
  await page.unmount()
})

test('where billing sells nothing, no plan and no error shows', async () => {
  for (const subscribed of [true, false]) {
    const page = await open({ subscribed })

    await sell([])
    page.hides(UNREACHABLE, LOADING + LOADING, 'Start with', 'Price', 'Upgrade to', 'Change plan')
    await page.unmount()
  }
})

test('a team at its limit can change plan while the plans are loading or unread', async () => {
  const page = await open({})

  page.shows('until you pause a computer or upgrade', 'Change plan', LOADING)
  page.hides('4 vCPUup to', UNREACHABLE)
  await fail()
  page.shows('until you pause a computer or upgrade', UNREACHABLE)
  await page.click('Change plan')
  assert.deepEqual(opened, [['team', undefined]], 'the portal, which needs no plan')
  await page.click('Retry')
  await sell(PLANS)
  page.shows('Upgrade to Pro', 'Starter', 'Price')
  page.hides(UNREACHABLE)
  await page.unmount()
})

test('a member at the limit is told who can change the plan while the plans are unread', async () => {
  const page = await open({}, false)

  await fail()
  page.shows(
    'until you pause a computer or upgrade',
    'Only team administrators can change the plan.',
  )
  page.hides('Change plan')
  await page.unmount()
})

test('only a team known to be on the largest plan is not offered an upgrade', async () => {
  const page = await open({ limitVcpus: 12, usedVcpus: 12 })

  page.shows('or upgrade')
  await sell(PLANS)
  page.shows('until you pause a computer.')
  page.hides('or upgrade', 'Upgrade to')
  await page.unmount()
})
