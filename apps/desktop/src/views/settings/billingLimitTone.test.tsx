import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const point = { at: 0, used: 0, limit: 0 as number | null }

// The chart needs a size and a pointer; here its tooltip is always open on `point`.
const Nothing = () => null
const Children = ({ children }: { children?: ReactNode }) => createElement('div', null, children)

const recharts = await import('recharts')

mock.module('recharts', () => ({
  ...recharts,
  Area: Nothing,
  AreaChart: Children,
  Line: Nothing,
  ResponsiveContainer: Children,
  Tooltip: ({ content }: { content: (props: unknown) => ReactNode }) =>
    content({ active: true, payload: [{ payload: { ...point } }] }),
  XAxis: Nothing,
  YAxis: Nothing,
}))
mock.module('../../api', () => ({
  api: {
    boxUsageHistory: () =>
      Promise.resolve({
        points: [{ at: '2026-01-01T00:00:00Z', usedVcpus: 2, limitVcpus: point.limit }],
      }),
  },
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
const { InUse, LimitCallout } = await import('./BillingParts')
const { BoxUsageChart } = await import('./BoxUsageChart')

async function html(node: ReactNode) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() => root.render(node))

    return container.innerHTML
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
}

const tone = (markup: string) => ({
  danger: markup.includes('status-danger'),
  warning: /(?:text|bg|border)-warning/.test(markup),
})

const billing = { open: () => undefined, opening: false } as never

for (const [usedVcpus, expected] of [
  [6, { danger: false, warning: true }],
  [8, { danger: true, warning: false }],
  [10, { danger: true, warning: false }],
] as const)
  test(`with ${String(usedVcpus)} of 8 vCPU in use and no room for another computer`, async () => {
    const usage = { limitVcpus: 8, subscribed: true, usedVcpus, boxVcpus: 4 }

    assert.deepEqual(
      tone(
        await html(
          createElement(LimitCallout, {
            plans: [],
            billing,
            isAdmin: false,
            usage,
            message: 'No room',
            admin: null,
          }),
        ),
      ),
      expected,
    )
    assert.deepEqual(
      tone(await html(createElement(InUse, { usage, rows: [], blocked: true }))),
      expected,
    )
  })

for (const [name, used, limit, showLimit, danger] of [
  ['no plan, nothing running', 0, 0, false, false],
  ['no plan, past use', 2, 0, false, false],
  ['a limit of 0 on a plan', 0, 0, true, false],
  ['a limit that is not shown', 8, 8, false, false],
  ['below the limit', 6, 8, true, false],
  ['at the limit', 8, 8, true, true],
] as const)
  test(`the vCPU chart's tooltip is ${danger ? 'red' : 'not red'}: ${name}`, async () => {
    Object.assign(point, { used, limit })
    const markup = await html(createElement(BoxUsageChart, { teamId: 't', showLimit }))

    assert.match(markup, /vCPU running/)
    assert.equal(tone(markup).danger, danger)
  })
